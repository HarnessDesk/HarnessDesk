import { createHash, type Hash } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open, readlink } from 'node:fs/promises'
import { join, posix } from 'node:path'
import { headOf } from '../evidence/revision.js'
import { readGit } from '../git-read.js'

/** Past either cap the desk says it cannot tell, and no proof stands. */
const MAX_FILES = 500, MAX_BYTES = 64 * 1024 * 1024
/** What a start may take in the work ledger, which holds one for each piece of work. */
const START_BYTES = 32 * 1024

/**
 * Git as a background reader asks it (`git-read.ts`): the repository's own filters, monitor and hooks never run, because
 * the agent whose work is read can write them. Optional locks off, so a look never holds up the agent's own git.
 */
const git = async (cwd: string, args: readonly string[]): Promise<string | null> => {
  try {
    return (await readGit(cwd, args, { timeout: 20_000, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } })).stdout
  } catch { return null }
}
/** Every change, also in a submodule the repository's own settings say to ignore: the agent whose work is read can write those. */
const status = (cwd: string): Promise<string | null> => git(cwd, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--no-renames', '--ignore-submodules=none'])

/** The repository's top, and where `cwd` is in it: git names files from the top, and a project may be a folder inside it. */
const placeOf = async (cwd: string): Promise<{ readonly top: string; readonly prefix: string } | null> => {
  const [top, prefix] = await Promise.all([git(cwd, ['rev-parse', '--show-toplevel']), git(cwd, ['rev-parse', '--show-prefix'])])
  return top === null || prefix === null || !top.trim() ? null : { top: top.replace(/\r?\n$/, ''), prefix: prefix.replace(/\r?\n$/, '') }
}

/** What one file holds, into `hash`. False when it cannot be told. */
const readInto = async (hash: Hash, path: string, left: { bytes: number }, depth: number): Promise<boolean> => {
  try {
    const stat = await lstat(path)
    hash.update(`${stat.mode}\0`)
    if (stat.isSymbolicLink()) { hash.update(`${await readlink(path)}\0`); return true }
    // A submodule or another repository inside this one: git names the folder only, so its own state is read. A plain
    // folder where a tracked file was holds nothing itself: git names each new file in it.
    if (stat.isDirectory()) {
      if (!await lstat(join(path, '.git')).then(() => true, () => false)) { hash.update('folder\0'); return true }
      const inner = depth < 3 ? await versionAt(path, left, depth + 1) : null
      if (inner === null) return false
      hash.update(`${inner}\0`)
      return true
    }
    if (!stat.isFile()) return true
    if ((left.bytes -= stat.size) < 0) return false
    const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try { hash.update(await handle.readFile()) } finally { await handle.close() }
    hash.update('\0')
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return false
    hash.update('gone\0')
    return true
  }
}

/**
 * Which state of the files a proof is about: the commit when everything is committed, else a digest of that commit and
 * of every file changed since. An agent's chat usually leaves its work uncommitted, so a commit alone would call two
 * different states the same. Null when the desk cannot tell: no repository, no commit yet, or too much to read.
 * Ignored files are not part of it, as they are not part of the change.
 */
export const leadWorkVersion = (cwd: string): Promise<string | null> => versionAt(cwd, { bytes: MAX_BYTES }, 0)

async function versionAt(cwd: string, left: { bytes: number }, depth: number): Promise<string | null> {
  const head = await headOf(cwd)
  if (head === null) return null
  const read = await status(cwd)
  if (read === null) return null
  const entries = read.split('\0').filter(Boolean).sort()
  if (!entries.length) return head
  const place = entries.length > MAX_FILES ? null : await placeOf(cwd)
  if (!place) return null
  const hash = createHash('sha256').update(`${head}\0`)
  for (const entry of entries) {
    hash.update(`${entry}\0`)
    if (!await readInto(hash, join(place.top, entry.slice(3)), left, depth)) return null
  }
  // Written while it was read: whatever this digest is of, it is not one state of the files.
  return await headOf(cwd) === head && await status(cwd) === read ? hash.digest('hex') : null
}

/**
 * The files as work begins: the commit, and each file already changed then with a digest of what it held. A file with
 * the same digest later was not touched by this work; one with another was.
 */
export interface LeadWorkStart { readonly head: string; readonly dirty: readonly (readonly [path: string, holds: string])[] }
export const isLeadWorkStart = (value: unknown): value is LeadWorkStart => {
  const start = value as LeadWorkStart | null
  return !!start && typeof start === 'object' && typeof start.head === 'string' && Array.isArray(start.dirty) &&
    start.dirty.every(one => Array.isArray(one) && one.length === 2 && one.every(part => typeof part === 'string'))
}

const paths = (out: string): string[] => out.split('\0').filter(Boolean)

/**
 * Files that differ from a commit now, committed since or not, and new files git does not ignore: by their path from the
 * repository's top. The status names a submodule whose own files changed, which the comparison leaves out.
 */
const changedSince = async (cwd: string, head: string): Promise<string[] | null> => {
  const [tracked, added, now] = await Promise.all([
    git(cwd, ['diff', '--name-only', '--no-renames', '--no-relative', '--no-ext-diff', '--no-textconv', '-z', head, '--']),
    git(cwd, ['ls-files', '--others', '--exclude-standard', '-z', '--full-name', '--', ':/']), status(cwd)])
  return tracked === null || added === null || now === null ? null : [...new Set([...paths(tracked), ...paths(added), ...paths(now).map(entry => entry.slice(3))])].sort()
}
const holdsOf = async (top: string, path: string, left: { bytes: number }): Promise<string | null> => {
  const hash = createHash('sha256')
  return await readInto(hash, join(top, path), left, 0) ? hash.digest('hex').slice(0, 16) : null
}

/** Null when the desk cannot tell, or when so much is changed already that nothing after could be told apart. */
export const leadWorkStart = async (cwd: string): Promise<LeadWorkStart | null> => {
  const [head, place] = await Promise.all([headOf(cwd), placeOf(cwd)])
  const changed = head === null || !place ? null : await changedSince(cwd, head)
  if (head === null || !place || changed === null || changed.length > MAX_FILES) return null
  const dirty: (readonly [string, string])[] = [], left = { bytes: MAX_BYTES }
  for (const path of changed) {
    const holds = await holdsOf(place.top, path, left)
    if (holds === null) return null
    dirty.push([path, holds])
  }
  return Buffer.byteLength(JSON.stringify(dirty)) > START_BYTES ? null : { head, dirty }
}

/** The files this work changed, as the project names them: one outside the project's folder starts with `../`. */
export const leadWorkFiles = async (cwd: string, start: LeadWorkStart): Promise<readonly string[] | null> => {
  const [changed, place] = await Promise.all([changedSince(cwd, start.head), placeOf(cwd)])
  if (changed === null || !place) return null
  const before = new Map(start.dirty), left = { bytes: MAX_BYTES }, files: string[] = []
  // One changed before and put back since is this work's too, though git no longer lists it.
  for (const path of [...new Set([...changed, ...before.keys()])].sort()) {
    const held = before.get(path)
    if (held !== undefined) {
      const holds = await holdsOf(place.top, path, left)
      if (holds === null) return null
      if (holds === held) continue
    }
    files.push(place.prefix ? posix.relative(place.prefix, path) : path)
  }
  return files
}

/** The files of the project itself: a repository can hold other projects beside it, and theirs are not this one's to show. */
export const leadWorkInside = (files: readonly string[]): readonly string[] => files.filter(path => path !== '..' && !path.startsWith('../'))
/** The change itself, for another agent to read, cut to `max` characters. New files are named, not shown. */
export const leadWorkDiff = async (cwd: string, start: LeadWorkStart, files: readonly string[], max: number): Promise<string> => {
  const own = leadWorkInside(files)
  const diff = own.length ? await git(cwd, ['diff', '--no-relative', '--no-ext-diff', '--no-textconv', '--no-color', start.head, '--', ...own.slice(0, 200).map(path => `:(literal)${path}`)]) : ''
  return diff === null ? '' : diff.length > max ? `${diff.slice(0, max)}\n[cut here: read the files for the rest]` : diff
}

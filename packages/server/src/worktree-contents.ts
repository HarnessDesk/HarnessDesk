import { createHash } from 'node:crypto'
import type { Dirent } from 'node:fs'
import { basename, dirname, join, relative, resolve } from 'node:path'

import { readGit, streamGitFields } from './git-read.js'
import { lstat, readdir, readFile } from './plain-fs.js'
import { parsePorcelain } from './porcelain.js'
import { holdRoots, rootHeld } from './workspace.js'
import { REMOVING } from './worktree-removal.js'

/**
 * What a worktree holds, for a removal nobody is asked about.
 *
 * Git answers folder by folder. A folder it ignores as a whole counts as
 * packages or build output only when its name is on the list below and the
 * file that makes it stands beside it. Everything else Git ignores is the
 * person's own and is named, and whatever cannot be read, or not in time, is
 * not an answer. The list is ours alone: a project cannot add to it, since an
 * agent can write in the project.
 *
 * Links are never followed. The known limit: `node_modules` is looked at on
 * top only, so an `.env` put deep inside it is not seen.
 */
export interface WorktreeContents {
  /** `output`: nothing, or only packages and build output. */
  readonly holds: 'output' | 'own' | 'unknown'
  /** The packages and build output there, as Git names them. */
  readonly output: readonly string[]
  /** What Git does not keep and nothing makes again, by name. */
  readonly own: readonly string[]
  /** Files with changes that are not committed, untracked ones included. */
  readonly changed: readonly string[]
  /** One of the names in `own` is a repository. */
  readonly repository: boolean
  /** Why it cannot be told, as the end of "because …". */
  readonly reason?: string
}

/** At most three names, in words. */
const named = (names: readonly string[]): string => {
  const shown = names.slice(0, 3), more = names.length - shown.length
  const last = more ? `${more} more` : shown.length > 1 ? shown.pop()! : null
  return `${shown.join(', ')}${last ? ` and ${last}` : ''}`
}

/** Why a worktree stays, as the end of "because …": with the names of what is only there. */
export const whyKept = ({ changed, own, reason }: WorktreeContents): string => reason ?? (
  !changed.length ? `it holds ${named(own)}`
  : `it has changes that are not committed: ${named([...changed].sort())}${own.length ? `. It also holds ${named(own)}` : ''}`)

/** Refuses a removal nobody was asked about: the folder holds something of the person's, or it cannot be told. */
export class WorktreeHeldError extends Error {
  constructor(readonly contents: WorktreeContents) { super(`The worktree was kept, because ${whyKept(contents)}.`) }
}

/** The folders that are made again, and the file beside each that says so. `.venv` carries its own. */
const MADE_BY: Readonly<Record<string, string>> = {
  node_modules: 'package.json', dist: 'package.json', build: 'package.json', '.build': 'Package.swift', target: 'Cargo.toml',
}
const ENVIRONMENT = '.venv', ENVIRONMENT_FILE = 'pyvenv.cfg'

/** Settings, keys and certificates, databases, installers and archives: never only build output. */
const OWN_NAME = new RegExp(`^(?:\\.env.*|id_(?:rsa|dsa|ecdsa|ed25519).*|.*\\.(?:${[
  'pem|key|p8|p12|pfx|crt|cer|der|csr|jks|keystore|kdbx|ppk|mobileprovision|provisionprofile',
  '(?:sqlite3?|db3?|mdb|realm|duckdb)(?:-wal|-shm|-journal)?',
  'dmg|pkg|ipa|apk|aab|exe|msi|deb|rpm|appimage|zip|tar(?:\\.[^.]+)?|tgz',
].join('|')}))$`, 'i')

/** What a Swift build writes for itself, at the places it writes them: every `.build` has its database. */
const SWIFT_OWN = /^(?:[^/]+-[^/]+-[^/]+\/)?build\.db$|\/XCBuildData\/build\.db$|^out\/Intermediates\.noindex\/.*\.xcent\.der$/

const CONTENTS_DEADLINE_MS = 20_000
const AT_ONCE = 32

class Unreadable extends Error {}

export const worktreeContents = (path: string, options: { readonly deadlineMs?: number } = {}): Promise<WorktreeContents> => read(path, options, readContents)

/**
 * What of the person's a worktree holds, down to each file's identity, size and
 * times, so that a file edited again after somebody looked is told from the one
 * they saw. Packages and build output count by name: tools rewrite them.
 */
export const worktreeKey = async (path: string): Promise<string> => {
  let key = ''
  const { holds, reason } = await read(path, {}, async (root, disk, signal) => {
    const contents = await readContents(root, disk, signal)
    key = await keyOf(root, contents, disk, signal)
    return contents
  })
  if (holds === 'unknown') throw new Error(`The worktree at ${path} could not be checked, because ${reason}.`)
  return key
}

const keyOf = async (root: string, contents: WorktreeContents, disk: Disk, signal: AbortSignal): Promise<string> => {
  const limits = { signal, killSignal: 'SIGKILL' as const, timeout: 0 }
  // What is staged can differ from the file beside it, and only Git has it.
  const [head, staged] = await Promise.all([
    readGit(root, ['rev-parse', 'HEAD'], limits),
    readGit(root, ['diff', '--cached', '--raw', '--no-abbrev', '--no-renames', '--no-ext-diff', '--no-textconv', '-z'], limits),
  ])
  const key = createHash('sha256').update(JSON.stringify([head.stdout, staged.stdout, contents.output]))
  const add = async (path: string): Promise<void> => {
    const info = await disk(() => lstat(join(root, path), { bigint: true })).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null
      throw error
    })
    const folder = info?.isDirectory() === true
    // A folder is its names; its size and times say no more than they do.
    key.update(JSON.stringify([path, ...!info ? [] : [info.mode, info.dev, info.ino, ...folder ? [] : [info.size, info.mtimeNs, info.ctimeNs]].map(String)]))
    if (folder) for (const name of (await disk(() => readdir(join(root, path)))).sort()) await add(`${path}/${name}`)
  }
  for (const path of new Set([...contents.changed, ...contents.own].map(path => path.replace(/\/$/, '')).sort())) await add(path)
  return key.digest('hex')
}

const read = async (path: string, options: { readonly deadlineMs?: number }, work: (root: string, disk: Disk, signal: AbortSignal) => Promise<WorktreeContents>): Promise<WorktreeContents> => {
  const unknown = (reason: string): WorktreeContents => ({ holds: 'unknown', output: [], own: [], changed: [], repository: false, reason })
  const late = 'its files could not be read in time'
  if (rootHeld(path)) return unknown(late)
  const deadline = new AbortController(), pending = new Set<Promise<unknown>>()
  const ended = new Promise<never>((_, reject) => deadline.signal.addEventListener('abort', () => reject(new Unreadable(late)), { once: true }))
  ended.catch(() => {})
  const timer = setTimeout(() => deadline.abort(), options.deadlineMs ?? CONTENTS_DEADLINE_MS)
  if (options.deadlineMs === 0) deadline.abort()
  /** One read of the disk. A mount that never answers is remembered, so that the next check does not wait for it too. */
  const disk: Disk = read => {
    if (deadline.signal.aborted) throw new Unreadable(late)
    const call = read()
    pending.add(call)
    void call.then(() => pending.delete(call), () => pending.delete(call))
    return call
  }
  try {
    const reading = work(path, disk, deadline.signal)
    reading.catch(() => {}) // What the stopped work says on its way down has no one to hear it.
    return await Promise.race([reading, ended])
  } catch (error) {
    if (deadline.signal.aborted) {
      if (pending.size) holdRoots([resolve(path)], [...pending])
      return unknown(late)
    }
    const at = (error as NodeJS.ErrnoException).path
    const name = typeof at === 'string' ? relative(path, at) : ''
    return unknown(error instanceof Unreadable ? error.message
      : name && !name.startsWith('..') ? `${name.replaceAll('\\', '/')} could not be read` : 'its files could not be read')
  } finally {
    clearTimeout(timer)
  }
}

type Disk = <T>(read: () => Promise<T>) => Promise<T>

const readContents = async (root: string, disk: Disk, signal: AbortSignal): Promise<WorktreeContents> => {
  const limits = { signal, killSignal: 'SIGKILL' as const, timeout: 0 }
  const output: string[] = [], own: string[] = [], changed: string[] = []
  let repository = false
  const [status, unseen] = await Promise.all([
    // `matching` names a folder only when a rule ignores the folder itself, and Git does not look into it.
    readGit(root, ['status', '--porcelain=v1', '-z', '--ignored=matching', '--untracked-files=normal', '--ignore-submodules=none'], limits),
    unreported(root, disk, limits),
  ])
  own.push(...unseen.own)
  repository ||= unseen.repository
  const entries = parsePorcelain(status.stdout), edits = entries.filter(entry => entry.index !== '!')
  // Files only missing, where a removal of ours had begun, are its work. Without that record they are the person's.
  const cutOff = edits.length > 0 && edits.every(entry => entry.index === ' ' && entry.worktree === 'D') && await kindAt(unseen.removing, disk) === 'file'
  if (!cutOff) changed.push(...edits.map(entry => entry.path))
  const missing = new Set(cutOff ? edits.map(entry => entry.path) : [])
  for (const entry of entries) {
    if (entry.index !== '!') continue
    const found = await ignoredEntry(root, entry.path.replace(/\/$/, ''), disk, missing)
    if (found === null) own.push(entry.path)
    else if (found.own.length) { own.push(...found.own); repository ||= found.repository }
    else output.push(entry.path)
  }
  own.sort()
  return { holds: own.length || changed.length ? 'own' : 'output', output, own, changed, repository }
}

/**
 * What the status leaves out: a repository inside a tracked folder, a
 * submodule's folder with files in it or its data in Git's own entry, and an
 * edited file Git was told not to look at.
 */
const unreported = async (root: string, disk: Disk, limits: { readonly signal: AbortSignal; readonly timeout: number }): Promise<{ readonly own: string[]; readonly repository: boolean; readonly removing: string }> => {
  const folders = new Set<string>(), links: string[] = [], own: string[] = [], skipped: string[] = []
  await streamGitFields(root, ['ls-files', '-v', '--stage', '-z'], record => {
    const tab = record.indexOf('\t'), path = record.slice(tab + 1), tag = record[0]!
    if (tab < 0) throw new Error('Git’s list of files could not be read.')
    if (record.startsWith('160000 ', 2)) { links.push(path); return }
    if (tag >= 'a' && tag <= 'z') own.push(path)
    else if (tag === 'S') skipped.push(path)
    for (let at = path.lastIndexOf('/'); at > 0; at = path.lastIndexOf('/', at - 1)) {
      const folder = path.slice(0, at)
      if (folders.has(folder)) break
      folders.add(folder)
    }
  }, limits)
  let repository = false
  await each(skipped, async path => { if (await kindAt(join(root, path), disk)) own.push(path) })
  await each([...folders], async folder => {
    if (await kindAt(join(root, folder, '.git'), disk)) { own.push(`${folder}/`); repository = true }
  })
  await each(links, async link => {
    const kind = await kindAt(join(root, link), disk)
    if (kind === null || kind === 'folder' && !(await disk(() => readdir(join(root, link)))).length) return
    own.push(`${link}/`)
    repository = true
  })
  // A submodule that was taken out again leaves its repository, commits included, in the entry that goes with the worktree.
  const modules = (await readGit(root, ['rev-parse', '--path-format=absolute', '--git-path', 'modules'], limits)).stdout.replace(/\r?\n$/, '')
  const kept = !repository && await kindAt(modules, disk) === 'folder' ? await disk(() => readdir(modules)) : []
  if (kept.length) { own.push(...kept.map(name => `${name}/`)); repository = true }
  return { own, repository, removing: join(dirname(modules), REMOVING) }
}

/** An entry Git ignores: null when it is the person's own, otherwise what of theirs is inside. */
const ignoredEntry = async (root: string, path: string, disk: Disk, missing: ReadonlySet<string>): Promise<{ readonly own: readonly string[]; readonly repository: boolean } | null> => {
  const name = basename(path), kind = await kindAt(join(root, path), disk), nothing = { own: [], repository: false }
  if (kind === 'file') return name === '.DS_Store' || name.endsWith('.tsbuildinfo') ? nothing : null
  if (kind !== 'folder' && kind !== 'link') return null
  const maker = Object.hasOwn(MADE_BY, name) ? join(dirname(path), MADE_BY[name]!) : name === ENVIRONMENT && kind === 'folder' ? join(path, ENVIRONMENT_FILE) : null
  if (!maker || !missing.has(maker.replaceAll('\\', '/')) && await kindAt(join(root, maker), disk) !== 'file') return null
  if (kind === 'link') return nothing // Only the link goes.
  return name === 'node_modules' ? ownOnTop(root, path, disk) : ownWithin(root, path, disk)
}

const entriesOf = (root: string, folder: string, disk: Disk): Promise<Dirent[]> =>
  disk(() => readdir(join(root, folder), { withFileTypes: true }))

const isRepository = (entries: readonly Dirent[]): boolean => {
  const names = new Set(entries.map(entry => entry.name.toLowerCase()))
  // A bare one has no `.git`.
  return names.has('.git') || names.has('head') && names.has('objects')
}

const ownWithin = async (root: string, top: string, disk: Disk): Promise<{ readonly own: string[]; readonly repository: boolean }> => {
  const own: string[] = []
  let repository = false
  for (let level = [top]; level.length;) {
    const next: string[] = []
    await each(level, async folder => {
      const entries = await entriesOf(root, folder, disk)
      if (isRepository(entries)) { own.push(`${folder}/`); repository = true; return }
      for (const entry of entries) {
        const path = `${folder}/${entry.name}`
        if (OWN_NAME.test(entry.name) && !await madeByTool(root, top, path, entry, disk)) own.push(entry.isDirectory() ? `${path}/` : path)
        else if (entry.isDirectory()) next.push(path)
      }
    })
    level = next
  }
  return { own, repository }
}

/** Packages are many and are not read. Only what lies on top is: a clone, a patch being written, a file put there. */
const ownOnTop = async (root: string, top: string, disk: Disk): Promise<{ readonly own: string[]; readonly repository: boolean }> => {
  const entries = await entriesOf(root, top, disk)
  if (isRepository(entries)) return { own: [`${top}/`], repository: true }
  const own: string[] = [], packages: string[] = []
  let repository = false
  for (const entry of entries) {
    const path = `${top}/${entry.name}`
    if (entry.name === '.pnpm_patches') own.push(`${path}/`)
    // A package may be called `lodash.zip`, so a folder's name says nothing here.
    else if (/^\.env/i.test(entry.name) || entry.isFile() && OWN_NAME.test(entry.name)) own.push(path)
    else if (entry.isDirectory() && entry.name.startsWith('@')) {
      for (const scoped of await entriesOf(root, path, disk)) if (scoped.isDirectory()) packages.push(`${path}/${scoped.name}`)
    } else if (entry.isDirectory() && !entry.name.startsWith('.')) packages.push(path)
  }
  await each(packages, async path => {
    if (!await kindAt(join(root, path, '.git'), disk) &&
      !(await kindAt(join(root, path, 'HEAD'), disk) && await kindAt(join(root, path, 'objects'), disk))) return
    own.push(`${path}/`)
    repository = true
  })
  return { own, repository }
}

/**
 * A file with such a name that its tool can be shown to have written: Swift's
 * own database, or a file of a Python package that is byte for byte the one
 * its record of installed files lists. Every environment with pip in it holds
 * certificates and small programs of that kind.
 */
const madeByTool = async (root: string, top: string, path: string, entry: Dirent, disk: Disk): Promise<boolean> => {
  if (!entry.isFile()) return false
  if (basename(top) === '.build') return SWIFT_OWN.test(path.slice(top.length + 1))
  const site = basename(top) === ENVIRONMENT ? /^(.*\/site-packages)\/(.+)$/.exec(path) : null
  if (!site) return false
  const [, packages, file] = site
  for (const installed of await entriesOf(root, packages!, disk)) {
    if (!installed.isDirectory() || !installed.name.endsWith('.dist-info')) continue
    const record = join(root, packages!, installed.name, 'RECORD')
    if (await kindAt(record, disk) !== 'file') continue
    const listed = (await disk(() => readFile(record, 'utf8'))).split(/\r?\n/).find(line => line.startsWith(`${file},sha256=`))
    if (!listed) continue
    const digest = createHash('sha256').update(await disk(() => readFile(join(root, path)))).digest('base64url')
    return listed.slice(file!.length + ',sha256='.length).split(',')[0]!.replace(/=+$/, '') === digest
  }
  return false
}

type Kind = 'file' | 'folder' | 'link' | 'other'
/** What stands at a path itself, or null when nothing does. Any other failure is one. */
const kindAt = async (path: string, disk: Disk): Promise<Kind | null> => {
  const info = await disk(() => lstat(path)).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null
    throw error
  })
  return info && (info.isSymbolicLink() ? 'link' : info.isDirectory() ? 'folder' : info.isFile() ? 'file' : 'other')
}

const each = async <T>(all: readonly T[], work: (one: T) => Promise<void>): Promise<void> => {
  for (let at = 0; at < all.length; at += AT_ONCE) await Promise.all(all.slice(at, at + AT_ONCE).map(work))
}

import { createHash } from 'node:crypto'
import type { Dirent } from 'node:fs'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, relative, resolve } from 'node:path'

import { GitWarning, readCheckout, type CheckoutReader } from './git-read.js'
import { lstat, readdir, readFile, rm } from './plain-fs.js'
import { parsePorcelain } from './porcelain.js'
import { holdRoots, rootHeld } from './workspace.js'
import { worktreeEntryOf, type Checkout } from './worktree-entry.js'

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
 * Links are never followed. The known limits: `node_modules` is looked at on
 * top only, so neither an `.env` put deep inside it nor an edit in a package
 * is seen.
 *
 * Git is told which folder and which entry it reads (`Checkout`), and never
 * finds them itself: the same look works in a folder that a removal has moved
 * aside, and no setting can point it at another one.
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

/** Settings, keys and certificates, databases and their copies, installers and archives: never only build output. */
const DATABASE = '(?:sqlite3?|db3?|mdb|realm|duckdb)(?:-wal|-shm|-journal)?'
const OWN_NAME = new RegExp(`^(?:\\.env.*|id_(?:rsa|dsa|ecdsa|ed25519).*|.*\\.(?:${[
  'pem|key|p8|p12|pfx|crt|cer|der|csr|jks|keystore|kdbx|ppk|mobileprovision|provisionprofile',
  DATABASE, `${DATABASE}(?:[._-](?:bak|old|orig|backup|copy|\\d+)|~)+`,
  'dmg|pkg|ipa|apk|aab|exe|msi|deb|rpm|appimage|zip|7z|rar|gz|xz|tar(?:\\.[^.]+)?|tgz|txz',
].join('|')}))$`, 'is')

/** Words that say a file holds settings or secrets: `env.local`, `prod.env`, `api-token.txt`, `apiKey.json`. */
const OWN_WORD = /^(?:env|keys?|secrets?|tokens?|credentials?)$/
const saysOwn = (name: string): boolean =>
  name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).some(word => OWN_WORD.test(word))
/** Code a build writes is named after what it does: `token.js`, `env.d.ts`, `libsecrets.rlib`. */
const CODE = /\.(?:[cm]?jsx?|d\.[cm]?ts|map|s?css|html?|svg|wasm|py[ciod]?|class|o|d|a|so|dylib|dll|lib|pdb|rlib|rmeta|swift|swift(?:module|doc|deps|sourceinfo|interface)|h|hpp|cc?|cpp|mm?|modulemap|dia)(?:\.gz)?$/is
/** The copy a web server sends, beside or instead of the page or script it was made from. */
const COMPRESSED = /\.(?:[cm]?js|css|html?|svg|wasm|map)\.gz$/is
/** Cargo names every folder and file after the crate and a hash of it: `env_logger-0123456789abcdef`. */
const CARGO = /\/(?:\.fingerprint|incremental)\/|-[0-9a-f]{16}(?:\.[^/]*)?$/

/** What a Swift build writes for itself, at the places it writes them: every `.build` has its database. */
const SWIFT_OWN = /^(?:[^/]+-[^/]+-[^/]+\/)?build\.db$|\/XCBuildData\/build\.db$|^out\/Intermediates\.noindex\/.*\.xcent\.der$/

const CONTENTS_DEADLINE_MS = 20_000
/** Reads every file it finds, for a folder that is in nobody's way meanwhile. */
const CUT_OFF_DEADLINE_MS = 120_000
const AT_ONCE = 32

class Unreadable extends Error {}

/** `at` is a worktree's path, or its two halves where a removal has moved the folder aside. */
export const worktreeContents = (at: string | Checkout, options: LookOptions = {}): Promise<WorktreeContents> =>
  read(at, options, (git, disk) => readContents(git, disk, options))

export interface LookOptions {
  readonly deadlineMs?: number
  /** The answer is only shown, and nothing is removed on the strength of it: Git's status is not read a second time. */
  readonly toShow?: boolean
}

/**
 * What a worktree holds, down to each file's identity, size and times, so that
 * one edited or added after somebody looked is told from what they saw. Of
 * `node_modules` it holds what lies on top, as the rule itself reads it.
 */
export const worktreeKey = async (at: string | Checkout): Promise<string> => {
  const { contents, key } = await worktreeLook(at)
  if (contents.holds === 'unknown') throw new Error(`The worktree at ${typeof at === 'string' ? at : at.folder} could not be checked, because ${contents.reason}.`)
  return key
}

/** Both answers from one reading. The key says nothing when the contents could not be told. */
export interface WorktreeLook { readonly contents: WorktreeContents; readonly key: string }
export const worktreeLook = async (at: string | Checkout, options: LookOptions = {}): Promise<WorktreeLook> => {
  let key = ''
  const contents = await read(at, options, async (git, disk) => {
    const inside: string[] = []
    const found = await readContents(git, disk, options, path => { inside.push(path) })
    key = await keyOf(git, found, inside, disk)
    return found
  })
  return { contents, key }
}

const keyOf = async (git: CheckoutReader, contents: WorktreeContents, inside: readonly string[], disk: Disk): Promise<string> => {
  // What is staged can differ from the file beside it, and only Git has it.
  const [head, staged] = await Promise.all([
    git.run(['rev-parse', 'HEAD', '--symbolic-full-name', 'HEAD']),
    git.run(['diff', '--cached', '--raw', '--no-abbrev', '--no-renames', '--no-ext-diff', '--no-textconv', '--ignore-submodules=dirty', '-z']),
  ])
  const facts = new Map<string, readonly string[]>(), folders: string[] = []
  const add = async (path: string): Promise<void> => {
    const info = await disk(() => lstat(join(git.root, path), { bigint: true })).catch(absent)
    const folder = info?.isDirectory() === true
    // A folder is its names; its size and times say no more than they do.
    facts.set(path, !info ? [] : [info.mode, info.dev, info.ino, ...folder ? [] : [info.size, info.mtimeNs, info.ctimeNs]].map(String))
    if (folder && (theirs.has(path) || !listed.has(path))) folders.push(path)
  }
  const listed = new Set([...contents.output, ...inside].map(path => path.replace(/\/$/, '')))
  // A repository in build output was only named. Here it counts to its last file.
  const theirs = new Set([...contents.changed, ...contents.own].map(path => path.replace(/\/$/, '')))
  await each([...listed], add)
  await each([...theirs].filter(path => !facts.has(path)), add)
  while (folders.length) {
    const below: string[] = []
    await each(folders.splice(0), async folder => { for (const name of await disk(() => readdir(join(git.root, folder)))) below.push(`${folder}/${name}`) })
    await each(below, add)
  }
  return createHash('sha256').update(JSON.stringify([head, staged, contents.output, [...facts].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)])).digest('hex')
}

/** What Git leaves in an entry whose checkout it did not finish. Anything else came from work in it. */
const UNFINISHED = new Set(['HEAD', 'ORIG_HEAD', 'commondir', 'gitdir', 'locked', 'index', 'index.lock', 'logs', 'refs', 'info', 'config.worktree', 'harnessdesk'])

/**
 * Whether a folder holds nothing but what a checkout that was cut off wrote in
 * it: files of its commit as Git writes them, or the beginning of one. Then,
 * and only then, `holds` is `output`. Files that are missing are the ones it
 * did not get to. What Git ignores was never written by a checkout.
 */
export const cutOffContents = async (at: Checkout, detachedAt?: string): Promise<WorktreeContents> => {
  // Stopped before the first file, there may be too little for Git to read, and nothing to ask it about.
  const bare = await readdir(at.folder).then(async names => names.every(name => name === '.git') && await readdir(at.entry), () => false as const)
  if (bare && bare.every(name => UNFINISHED.has(name) && name !== 'index')) return { holds: 'output', output: [], own: [], changed: [], repository: false }
  return read(at, { deadlineMs: CUT_OFF_DEADLINE_MS }, (git, disk, signal) => readCutOff(at, detachedAt, git, disk, signal))
}

const readCutOff = async (at: Checkout, detachedAt: string | undefined, git: CheckoutReader, disk: Disk, signal: AbortSignal): Promise<WorktreeContents> => {
  const entry = await disk(() => readdir(at.entry))
  const work = entry.filter(name => !UNFINISHED.has(name) && !/^sharedindex\./.test(name))
  if (work.length) throw new Unreadable(`Git has work in progress there (${named(work.sort())})`)
  const head = (await disk(() => readFile(join(at.entry, 'HEAD'), 'utf8'))).trim()
  if (detachedAt === undefined ? !head.startsWith('ref: refs/heads/') : head !== detachedAt) throw new Unreadable('it is no longer at the commit it was made from')
  const staged = entry.includes('index')
    ? (await git.run(['diff', '--cached', '--name-only', '--no-renames', '--no-ext-diff', '--no-textconv', '--ignore-submodules=dirty', '-z', 'HEAD'])).split('\0').filter(Boolean) : []
  // The checkout writes its index last, so there may be none: one of our own is read instead.
  const own = await mkdtemp(join(tmpdir(), 'hd-cut-off-'))
  try {
    return await readCheckout(at, { ...limitsOf(signal), env: { ...process.env, GIT_INDEX_FILE: join(own, 'index') } }, async fresh => {
      await fresh.run(['read-tree', 'HEAD'])
      const [status, unseen] = [parsePorcelain(await fresh.run(['status', '--porcelain=v1', '-z', '--ignored=matching', '--untracked-files=all', '--no-renames', '--ignore-submodules=none'])), await unreported(fresh, disk)]
      const changed = [...staged], ignored = [...unseen.own]
      for (const { index, worktree, path } of status) {
        if (index === ' ' && worktree === 'D') continue
        if (index === '!') ignored.push(path)
        else if (index !== ' ' || worktree !== 'M' || !await isBeginning(fresh, path, disk)) changed.push(path)
      }
      return { holds: changed.length || ignored.length ? 'own' : 'output', output: [], own: ignored.sort(), changed: [...new Set(changed)], repository: unseen.repository }
    })
  } finally { await rm(own, { recursive: true, force: true }) }
}

/** The file is shorter than its commit's, and the same as far as it goes. */
const isBeginning = async (git: CheckoutReader, path: string, disk: Disk): Promise<boolean> => {
  if (await kindAt(join(git.root, path), disk) !== 'file') return false
  const there = await disk(() => readFile(join(git.root, path)))
  let at = 0, same = true
  await git.stream(['cat-file', '--filters', `HEAD:${path}`], chunk => {
    if (at < there.length) same &&= chunk.subarray(0, there.length - at).equals(there.subarray(at, at + chunk.length))
    at += chunk.length
  })
  return same && there.length < at
}

const limitsOf = (signal: AbortSignal) => ({ signal, killSignal: 'SIGKILL' as const, timeout: 0 })

const read = async (at: string | Checkout, options: { readonly deadlineMs?: number }, work: (git: CheckoutReader, disk: Disk, signal: AbortSignal) => Promise<WorktreeContents>): Promise<WorktreeContents> => {
  const path = typeof at === 'string' ? at : at.folder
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
    const reading = (async () => readCheckout(typeof at === 'string' ? await disk(() => worktreeEntryOf(at)) : at, limitsOf(deadline.signal),
      git => work(git, disk, deadline.signal)))()
    reading.catch(() => {}) // What the stopped work says on its way down has no one to hear it.
    return await Promise.race([reading, ended])
  } catch (error) {
    if (deadline.signal.aborted) {
      if (pending.size) holdRoots([resolve(path)], [...pending])
      return unknown(late)
    }
    const file = (error as NodeJS.ErrnoException).path
    const name = typeof file === 'string' ? relative(path, file) : ''
    return unknown(error instanceof Unreadable ? error.message
      // Git's own words name what it could not open, relative to the folder.
      : error instanceof GitWarning ? `Git could not read all of it (${error.message.split('\n')[0]!.replace(/^warning: /, '')})`
      : name && !name.startsWith('..') ? `${name.replaceAll('\\', '/')} could not be read` : 'its files could not be read')
  } finally {
    clearTimeout(timer)
  }
}

type Disk = <T>(read: () => Promise<T>) => Promise<T>

const STATUS = ['status', '--porcelain=v1', '-z', '--ignored=matching', '--untracked-files=normal', '--ignore-submodules=none']

/** `seen` hears of every file and folder looked at in packages and build output. */
const readContents = async (git: CheckoutReader, disk: Disk, options: LookOptions, seen?: (path: string) => void): Promise<WorktreeContents> => {
  const output: string[] = [], own: string[] = []
  // `matching` names a folder only when a rule ignores the folder itself, and Git does not look into it.
  const [status, unseen] = await Promise.all([git.run(STATUS), unreported(git, disk)])
  own.push(...unseen.own)
  let repository = unseen.repository
  const entries = parsePorcelain(status), changed = entries.filter(entry => entry.index !== '!').map(entry => entry.path)
  for (const entry of entries) {
    if (entry.index !== '!') continue
    const found = await ignoredEntry(git.root, entry.path.replace(/\/$/, ''), disk, seen)
    if (found === null) own.push(entry.path)
    else if (found.own.length) { own.push(...found.own); repository ||= found.repository }
    else output.push(entry.path)
  }
  // Going through build output can take seconds. Work saved meanwhile is what must not go, so Git looks last.
  if (!options.toShow && output.length && !own.length && !changed.length) {
    const again = await git.run(STATUS)
    if (again !== status) return await readContents(git, disk, options, seen)
  }
  own.sort()
  return { holds: own.length || changed.length ? 'own' : 'output', output, own, changed, repository }
}

/**
 * What the status leaves out: a repository inside a tracked folder, a
 * submodule's folder with files in it or its data in Git's own entry, and an
 * edited file Git was told not to look at.
 */
const unreported = async (git: CheckoutReader, disk: Disk): Promise<{ readonly own: string[]; readonly repository: boolean }> => {
  const { root } = git
  const folders = new Set<string>(), links: string[] = [], own: string[] = [], skipped: string[] = []
  await git.fields(['ls-files', '-v', '--stage', '-z'], record => {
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
  })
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
  const modules = join(git.gitDir, 'modules')
  const kept = !repository && await kindAt(modules, disk) === 'folder' ? await disk(() => readdir(modules)) : []
  if (kept.length) { own.push(...kept.map(name => `${name}/`)); repository = true }
  return { own, repository }
}

/** An entry Git ignores: null when it is the person's own, otherwise what of theirs is inside. */
const ignoredEntry = async (root: string, path: string, disk: Disk, seen?: (path: string) => void): Promise<{ readonly own: readonly string[]; readonly repository: boolean } | null> => {
  const name = basename(path), kind = await kindAt(join(root, path), disk), nothing = { own: [], repository: false }
  if (kind === 'file') return name === '.DS_Store' || name.endsWith('.tsbuildinfo') ? nothing : null
  if (kind !== 'folder' && kind !== 'link') return null
  const maker = Object.hasOwn(MADE_BY, name) ? join(dirname(path), MADE_BY[name]!) : name === ENVIRONMENT && kind === 'folder' ? join(path, ENVIRONMENT_FILE) : null
  if (!maker || await kindAt(join(root, maker), disk) !== 'file') return null
  if (kind === 'link') return nothing // Only the link goes.
  return name === 'node_modules' ? ownOnTop(root, path, disk, seen) : ownWithin(root, path, disk, seen)
}

const entriesOf = (root: string, folder: string, disk: Disk): Promise<Dirent[]> =>
  disk(() => readdir(join(root, folder), { withFileTypes: true }))

const isRepository = (entries: readonly Dirent[]): boolean => {
  const names = new Set(entries.map(entry => entry.name.toLowerCase()))
  // A bare one has no `.git`.
  return names.has('.git') || names.has('.hg') || names.has('.svn') || names.has('head') && names.has('objects')
}

const ownWithin = async (root: string, top: string, disk: Disk, seen?: (path: string) => void): Promise<{ readonly own: string[]; readonly repository: boolean }> => {
  const own: string[] = [], environment = basename(top) === ENVIRONMENT, cargo = basename(top) === 'target'
  let repository = false
  // A folder called `secrets` says what its files are, whatever they are called.
  for (let level = [{ folder: top, said: false }]; level.length;) {
    const next: typeof level = []
    await each(level, async ({ folder, said }) => {
      const entries = await entriesOf(root, folder, disk)
      if (isRepository(entries)) { own.push(`${folder}/`); repository = true; return }
      for (const entry of entries) {
        const path = `${folder}/${entry.name}`, says = said || saysOwn(entry.name) && !(cargo && CARGO.test(path.slice(top.length)))
        seen?.(path)
        const theirs = OWN_NAME.test(entry.name) && !COMPRESSED.test(entry.name)
          || !entry.isDirectory() && says && !CODE.test(entry.name)
          || environment && folder === top && /\.(?:md|txt)$/i.test(entry.name)
        if (theirs && !await madeByTool(root, top, path, entry, disk)) own.push(entry.isDirectory() ? `${path}/` : path)
        else if (entry.isDirectory()) next.push({ folder: path, said: says })
      }
    })
    level = next
  }
  return { own, repository }
}

/** Packages are many and are not read. Only what lies on top is: a clone, a patch being written, a file put there. */
const ownOnTop = async (root: string, top: string, disk: Disk, seen?: (path: string) => void): Promise<{ readonly own: string[]; readonly repository: boolean }> => {
  const entries = await entriesOf(root, top, disk)
  if (isRepository(entries)) return { own: [`${top}/`], repository: true }
  const own: string[] = [], packages: string[] = []
  let repository = false
  for (const entry of entries) {
    const path = `${top}/${entry.name}`
    seen?.(path)
    if (entry.name === '.pnpm_patches') own.push(`${path}/`)
    // A package may be called `lodash.zip`, so a folder's name says nothing here.
    else if (/^\.env/i.test(entry.name) || entry.isFile() && OWN_NAME.test(entry.name)) own.push(path)
    else if (entry.isDirectory() && entry.name.startsWith('@')) {
      for (const scoped of await entriesOf(root, path, disk)) if (scoped.isDirectory()) packages.push(`${path}/${scoped.name}`)
    } else if (entry.isDirectory() && !entry.name.startsWith('.')) packages.push(path)
  }
  await each(packages, async path => {
    if (!(await Promise.all(['.git', '.hg', '.svn'].map(name => kindAt(join(root, path, name), disk)))).some(Boolean) &&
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
  const site = basename(top) === ENVIRONMENT ? /^(.*\/site-packages)\/(.+)$/s.exec(path) : null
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

const absent = (error: NodeJS.ErrnoException): null => {
  if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null
  throw error
}

type Kind = 'file' | 'folder' | 'link' | 'other'
/** What stands at a path itself, or null when nothing does. Any other failure is one. */
const kindAt = async (path: string, disk: Disk): Promise<Kind | null> => {
  const info = await disk(() => lstat(path)).catch(absent)
  return info && (info.isSymbolicLink() ? 'link' : info.isDirectory() ? 'folder' : info.isFile() ? 'file' : 'other')
}

const each = async <T>(all: readonly T[], work: (one: T) => Promise<void>): Promise<void> => {
  for (let at = 0; at < all.length; at += AT_ONCE) await Promise.all(all.slice(at, at + AT_ONCE).map(work))
}

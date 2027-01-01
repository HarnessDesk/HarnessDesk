import { createHash } from 'node:crypto'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, relative, resolve } from 'node:path'

import { GitWarning, readCheckout, type CheckoutReader } from './git-read.js'
import { lstat, readdir, readFile, rm } from './plain-fs.js'
import { parsePorcelain } from './porcelain.js'
import { holdRoots, rootHeld } from './workspace.js'
import { HistoryUnread, worktreeEntryOf, type Checkout } from './worktree-entry.js'
import { mountedIn, MOUNTS_UNTOLD, MountsUntold, otherDiskAt } from './worktree-mounts.js'
import { whileLooking } from './worktree-removal.js'
import { each, isHollow, isWorst, ownOnTop, ownWithin, Tracked, worstFirst, type Found } from './worktree-output.js'
import { besidesReports } from './worktree-reports.js'
import { rewritten, shortCommit, trackedFile, unnamedCommits, type Disk, type TrackedFile } from './worktree-written.js'

/**
 * What a worktree holds, for a removal nobody is asked about.
 *
 * Git answers folder by folder. A folder it ignores as a whole counts as
 * packages or build output only when its name is on the list below and the
 * file that makes it stands beside it, and what is in it is then looked at as
 * well (`worktree-output.ts`). Everything else Git ignores is the person's own
 * and is named, and whatever cannot be read, or not in time, is not an answer.
 * The lists are ours alone: a project cannot add to them, since an agent can
 * write in the project. Nor is a file clean because Git says so: it is what a
 * checkout would write again (`worktree-written.ts`).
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
  /** `output`: nothing, or only packages, build output and test reports. */
  readonly holds: 'output' | 'own' | 'unknown'
  /** The packages and build output there, as Git names them. */
  readonly output: readonly string[]
  /** With `trash`: the folders with nothing but a test report in them (`worktree-reports.ts`). They go to the Trash. */
  readonly reports?: readonly string[]
  /** What Git does not keep and nothing makes again, by name. */
  readonly own: readonly string[]
  /** Files with changes that are not committed, untracked ones included. */
  readonly changed: readonly string[]
  /** One of the names in `own` is a repository. */
  readonly repository: boolean
  /** Why it cannot be told, as the end of "because …". */
  readonly reason?: string
  /** That reason is its history of commits. */
  readonly historyUnread?: true
  /** That reason is the time it took. Asked again, it may well be told. */
  readonly late?: true
  /** That reason is a disk mounted in it. */
  readonly otherDisk?: true
}

/** At most three names, in words. */
const named = (names: readonly string[]): string => {
  const shown = names.slice(0, 3), more = names.length - shown.length
  const last = more ? `${more} more` : shown.length > 1 ? shown.pop()! : null
  return `${shown.join(', ')}${last ? ` and ${last}` : ''}`
}

/** Why a worktree stays, as the end of "because …": with the names of what is only there. */
export const whyKept = ({ changed, own, reason }: WorktreeContents): string => reason ?? (
  !changed.length ? `it holds ${named(worstFirst([], own))}`
  : `it has changes that are not committed: ${named(worstFirst([...changed].sort(), []))}${own.length ? `. It also holds ${named(worstFirst([], own))}` : ''}`)

/** Refuses a removal nobody was asked about: the folder holds something of the person's, or it cannot be told. */
export class WorktreeHeldError extends Error {
  /** `worktreeLate`: a batch asks once more for one that was only not read in time. */
  readonly wireCode: string | undefined
  /** `trashed`: the test reports the Trash took before it was refused. */
  constructor(readonly contents: WorktreeContents, readonly trashed: readonly string[] = []) {
    super(`The worktree was kept, because ${whyKept(contents)}.`)
    this.wireCode = contents.late ? 'worktreeLate' : undefined
  }
}

/** The folders that are made again, and the file beside each that says so. `.venv` carries its own. */
const MADE_BY: Readonly<Record<string, string>> = {
  node_modules: 'package.json', dist: 'package.json', build: 'package.json', '.build': 'Package.swift', target: 'Cargo.toml',
}
const ENVIRONMENT = '.venv', ENVIRONMENT_FILE = 'pyvenv.cfg'

const CONTENTS_DEADLINE_MS = 20_000
/** Reads every file it finds, for a folder that is in nobody's way meanwhile. */
const CUT_OFF_DEADLINE_MS = 120_000

class Unreadable extends Error {}

/** `at` is a worktree's path, or its two halves where a removal has moved the folder aside. */
export const worktreeContents = (at: string | Checkout, options: LookOptions = {}): Promise<WorktreeContents> =>
  read(at, options, (git, disk) => readContents(git, disk, options))

export interface LookOptions {
  readonly deadlineMs?: number
  /** The answer is only shown, and nothing is removed on the strength of it: Git's status is not read a second time. */
  readonly toShow?: boolean
  /** Only a few words of a question wait for it. That it ran out of time says nothing about the disk, and holds up no other look. */
  readonly glance?: boolean
  /** There is a Trash, and whoever asks puts the test reports in it. Without it they are the person's own like any other folder. */
  readonly trash?: boolean
  /** The branch is deleted after the worktree, and its history of commits with it. */
  readonly branchGoes?: boolean
}

/**
 * What a worktree holds, down to each file's identity, size and times, so that
 * one edited or added after somebody looked is told from what they saw. Of
 * `node_modules` it holds what lies on top, as the rule itself reads it.
 */
export const worktreeKey = async (at: string | Checkout): Promise<string> => {
  const { contents, key } = await worktreeLook(at)
  if (contents.historyUnread) throw new HistoryUnread(contents.reason!)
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
  const output = [...contents.output, ...contents.reports ?? []], listed = new Set([...output, ...inside].map(path => path.replace(/\/$/, '')))
  // A repository in build output was only named. Here it counts to its last file.
  const theirs = new Set([...contents.changed, ...contents.own].map(path => path.replace(/\/$/, '')))
  await each([...listed], add)
  await each([...theirs].filter(path => !facts.has(path)), add)
  while (folders.length) {
    const below: string[] = []
    await each(folders.splice(0), async folder => { for (const name of await disk(() => readdir(join(git.root, folder)))) below.push(`${folder}/${name}`) })
    await each(below, add)
  }
  return createHash('sha256').update(JSON.stringify([head, staged, output, [...facts].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)])).digest('hex')
}

/**
 * What the question before a worktree is brought back tells of: its branch and
 * commit, and by name what Git ignores there, with the settings, keys and
 * databases in those folders. What is in a file does not count, since it was
 * said that the file goes. `whole` is false where a folder was not looked
 * into: too many files, or it cannot be read. `id` stands for all of it.
 */
export interface Shown { readonly branch: string | null; readonly ignored: readonly string[]; readonly whole: boolean; readonly id: string }
export const shownAt = (at: Checkout): Promise<Shown> => readCheckout(at, { timeout: 30_000, maxBuffer: 8 * 1024 * 1024 }, async git => {
  // The listing compares no file, so no filter has a word in it, and it is quick.
  const [head, commit, listed] = await Promise.all([readFile(join(git.gitDir, 'HEAD'), 'utf8'), git.run(['rev-parse', '--revs-only', 'HEAD']),
    git.run(['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z'])])
  const entries = listed.split('\0').filter(Boolean)
  let whole = true
  const inside = await worstWithin(git.root, entries.filter(path => path.endsWith('/') && basename(path) !== 'node_modules'), read => read(), () => { whole = false })
  // A database in use makes files beside it and takes them away again.
  const ignored = [...new Set([...entries, ...inside].map(path => path.replace(/-(?:wal|shm|journal)$/i, '')))].sort()
    .filter((path, at, all) => !(path.endsWith('/') && all[at + 1]?.startsWith(path)))
  const branch = /^ref: refs\/heads\/(.+)$/m.exec(head)?.[1] ?? null
  return { branch, ignored, whole, id: createHash('sha256').update(JSON.stringify([branch, commit.trim(), ignored, whole])).digest('hex').slice(0, 32) }
})

/** What Git leaves in an entry whose checkout it did not finish. Anything else came from work in it. */
const UNFINISHED = new Set(['HEAD', 'ORIG_HEAD', 'commondir', 'gitdir', 'locked', 'index', 'index.lock', 'logs', 'refs', 'info', 'config.worktree', 'harnessdesk', 'harnessdesk-written'])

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

/** Every look goes through here, and our own deletions wait for it. */
const read = (...look: Parameters<typeof readNow>): Promise<WorktreeContents> => whileLooking(() => readNow(...look))

const readNow = async (at: string | Checkout, options: { readonly deadlineMs?: number; readonly glance?: boolean }, work: (git: CheckoutReader, disk: Disk, signal: AbortSignal) => Promise<WorktreeContents>): Promise<WorktreeContents> => {
  const path = typeof at === 'string' ? at : at.folder
  const unknown = (reason: string): WorktreeContents => ({ holds: 'unknown', output: [], own: [], changed: [], repository: false, reason })
  let listing = false
  const late = 'its files could not be read in time', tooLate = (): WorktreeContents => ({ ...unknown(listing ? MOUNTS_UNTOLD : late), late: true })
  if (rootHeld(path)) return tooLate()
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
    const reading = (async () => {
      const checkout = typeof at === 'string' ? await disk(() => worktreeEntryOf(at)) : at
      listing = true
      const [place] = await mountedIn(checkout.folder)
      listing = false
      if (place !== undefined) return { ...unknown(otherDiskAt(place)), otherDisk: true as const }
      return readCheckout(checkout, limitsOf(deadline.signal), git => work(git, disk, deadline.signal))
    })()
    reading.catch(() => {}) // What the stopped work says on its way down has no one to hear it.
    return await Promise.race([reading, ended])
  } catch (error) {
    if (deadline.signal.aborted) {
      if (pending.size && !options.glance) holdRoots([resolve(path)], [...pending])
      return tooLate()
    }
    if (error instanceof MountsUntold) return { ...unknown(MOUNTS_UNTOLD), late: true }
    if (error instanceof HistoryUnread) return { ...unknown(error.reason), historyUnread: true }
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

const STATUS = ['status', '--porcelain=v1', '-z', '--ignored=matching', '--untracked-files=normal', '--ignore-submodules=none']

/** `seen` hears of every file and folder looked at in packages and build output. */
const readContents = async (git: CheckoutReader, disk: Disk, options: LookOptions, seen?: (path: string) => void): Promise<WorktreeContents> => {
  const output: string[] = [], own: string[] = [], whole: string[] = [], reports: string[] = []
  // `matching` names a folder only when a rule ignores the folder itself, and Git does not look into it.
  const [status, unseen] = await Promise.all([git.run(STATUS), unreported(git, disk)])
  own.push(...unseen.own)
  let repository = unseen.repository
  const entries = parsePorcelain(status), changed = entries.filter(entry => entry.index !== '!').map(entry => entry.path)
  const tracked = new Tracked(git.root, unseen.files, disk)
  for (const entry of entries) {
    if (entry.index !== '!') continue
    const path = entry.path.replace(/\/$/, ''), made = await ignoredEntry(git, path, tracked, disk, seen)
    const found = made ?? (options.trash && entry.path.endsWith('/') && !await sharesIgnored(git, path) ? await besidesReports(git.root, path, disk, seen) : null)
    if (found === null) (entry.path.endsWith('/') ? whole : own).push(entry.path)
    else if (found.own.length) { own.push(...found.own); repository ||= found.repository }
    else (made ? output : reports).push(entry.path)
  }
  // Asked after the build output, which can take seconds: something may have been saved in one meanwhile.
  await each(whole, async path => { if (!await isHollow(git.root, path.slice(0, -1), disk)) own.push(path) })
  // Git names a new folder and not what is in it. An .env in there is what the person has to hear of.
  const [inChanged, inOwn] = await Promise.all([changed, own].map(paths => worstWithin(git.root, paths.filter(path => path.endsWith('/')), disk)))
  // One that Git ignores is among those already.
  changed.push(...inChanged!.filter(path => !own.includes(path))); own.push(...inOwn!)
  const known = new Set([...changed, ...own]), [written, commits] = await Promise.all([rewritten(git, unseen.files, disk), unnamedCommits(git, disk, options.branchGoes)])
  changed.push(...written.changed.filter(path => !known.has(path)))
  own.push(...commits.map(id => `commit ${shortCommit(id)}`))
  const untold = written.untold.filter(path => !known.has(path))
  if (untold.length && (own.length || changed.length)) own.push(...untold)
  else if (untold.length) throw new Unreadable(`only the Git filter of ${named(untold)} can tell whether it holds more than the commit`)
  // Going through build output can take seconds. Work saved meanwhile is what must not go, so Git looks last.
  if (!options.toShow && (output.length || reports.length) && !own.length && !changed.length) {
    const again = await git.run(STATUS)
    if (again !== status) return await readContents(git, disk, options, seen)
  }
  own.sort()
  return { holds: own.length || changed.length ? 'own' : 'output', output, own, changed, repository, ...(reports.length ? { reports } : {}) }
}

/** Git names a folder below an ignored one only where that one has a tracked file in it. */
const sharesIgnored = async (git: CheckoutReader, path: string): Promise<boolean> => dirname(path) !== '.' &&
  git.run(['check-ignore', '--no-index', '-q', '--', dirname(path)]).then(() => true, (error: { code?: unknown }) => { if (error.code === 1) return false; throw error })

/**
 * What the status leaves out: a repository inside a tracked folder, a
 * submodule's folder with files in it or its data in Git's own entry, and an
 * edited file Git was told not to look at.
 */
const unreported = async (git: CheckoutReader, disk: Disk): Promise<Found & { readonly own: string[]; readonly files: readonly TrackedFile[] }> => {
  const { root } = git, files: TrackedFile[] = []
  const folders = new Set<string>(), links: string[] = [], own: string[] = [], skipped: string[] = []
  await git.fields(['ls-files', '-v', '--stage', '-z'], record => {
    const tab = record.indexOf('\t'), path = record.slice(tab + 1), tag = record[0]!
    const file = trackedFile(record)
    if (tab < 0 || !file) throw new Error('Git’s list of files could not be read.')
    files.push(file)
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
    if (kind === null || kind === 'folder' && await isHollow(root, link, disk)) return
    own.push(`${link}/`)
    repository = true
  })
  // A submodule that was taken out again leaves its repository, commits included, in the entry that goes with the worktree.
  const modules = join(git.gitDir, 'modules')
  const kept = !repository && await kindAt(modules, disk) === 'folder' ? await disk(() => readdir(modules)) : []
  if (kept.length) { own.push(...kept.map(name => `${name}/`)); repository = true }
  return { own, repository, files }
}

const LOOKED_THROUGH = 5_000, WORST_NAMED = 20
/**
 * The settings, keys and databases in folders that stay whole anyway. To name them a few are enough, so it ends after
 * so many. With `missed` it finds all, and says there that a folder was not looked into: one it cannot read, or one after so many files.
 */
const worstWithin = async (root: string, folders: readonly string[], disk: Disk, missed?: () => void): Promise<readonly string[]> => {
  const found: string[] = [], left = folders.map(folder => folder.replace(/\/$/, '')), most = missed ? Infinity : WORST_NAMED
  for (let seen = 0; left.length && seen < LOOKED_THROUGH && found.length < most;) {
    const folder = left.shift()!, entries = await disk(() => readdir(join(root, folder), { withFileTypes: true })).catch((error: NodeJS.ErrnoException) => {
      if (!missed) throw error
      if (error.code !== 'ENOENT') missed()
      return []
    })
    seen += entries.length
    for (const entry of entries) {
      if (entry.isDirectory()) { if (entry.name !== 'node_modules' && entry.name !== '.git') left.push(`${folder}/${entry.name}`) }
      else if (isWorst(entry.name)) found.push(`${folder}/${entry.name}`)
    }
  }
  if (left.length) missed?.()
  return found.sort().slice(0, most)
}

/** An entry Git ignores: null when it is the person's own, otherwise what of theirs is inside. */
const ignoredEntry = async ({ root, gitDir }: CheckoutReader, path: string, tracked: Tracked, disk: Disk, seen?: (path: string) => void): Promise<Found | null> => {
  const name = basename(path), kind = await kindAt(join(root, path), disk), nothing = { own: [], repository: false }
  if (kind === 'file') return name === '.DS_Store' || name.endsWith('.tsbuildinfo') ? nothing : null
  if (kind !== 'folder' && kind !== 'link') return null
  const maker = Object.hasOwn(MADE_BY, name) ? join(dirname(path), MADE_BY[name]!) : name === ENVIRONMENT && kind === 'folder' ? join(path, ENVIRONMENT_FILE) : null
  if (!maker || await kindAt(join(root, maker), disk) !== 'file') return null
  if (kind === 'link') return nothing // Only the link goes.
  return name === 'node_modules' ? ownOnTop(root, path, disk, seen) : ownWithin(root, gitDir, path, tracked, disk, seen)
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

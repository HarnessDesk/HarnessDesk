import { createHash } from 'node:crypto'
import type { Stats } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'

import { gitFiltersOff, gitMergeDriversOff } from './git-hardening.js'
import { readGit, streamGitFields } from './git-read.js'
import { GIT_REASON_NAMES, gitReason } from './git-reason.js'
import { isSha } from './git-revision.js'
import { lstat, readdir, readFile, readlink, realpath } from './plain-fs.js'
import { parsePorcelain } from './porcelain.js'

/**
 * Before Git writes in a person's checkout: which of their files stand where
 * it writes.
 *
 * Every action answers in the same two steps. It works out the paths Git will
 * write or remove, from the trees and never from a status. Then `standing`
 * looks on the disk at each of those paths and at each folder above it. What
 * is there and was not put there by Git is named, ignored or not. So the disk
 * answers for a name spelled otherwise, for a folder where a file goes, for a
 * repository inside the checkout, and for ignore rules that change on the way.
 */

export const MERGE_PREVIEW_FAILURE = 'Git could not preview the merge. No checkout files were changed.'

/**
 * Whether a merge preview that ended as a conflict (exit 1) could in fact not read what it needed. Git before 2.45
 * answers so, with files it only guesses, and says what is missing on its error output alone.
 */
export const previewUnread = (stderr: string | undefined): boolean => /^(?:error|fatal): /m.test(stderr ?? '')
const CHECK_FAILURE = 'Git could not check which files are in the way. No checkout files were changed.'

const LEFT_OUT = 'This clone leaves out some of its contents, and without them Git could not check which files are in the way. Try again when the remote it came from can be reached. No checkout files were changed.'

/** A stop in words of its own, said as it is. */
class Stop extends Error {}

const git = async (root: string, args: readonly string[]): Promise<string> =>
  (await readGit(root, args, { timeout: 60_000 })).stdout

const listGit = (root: string, args: readonly string[], onField: Parameters<typeof streamGitFields>[2]): Promise<void> =>
  streamGitFields(root, args, onField, { timeout: 60_000 })

const absent = (error: NodeJS.ErrnoException): null => {
  if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null
  throw error
}

/** Git's own "no" (exit 1) as an answer, and any other failure as one. */
const unless1 = <T>(answer: T) => (error: unknown): T => {
  if ((error as { code?: unknown }).code === 1) return answer
  throw error
}

// ------------------------------------------------------ what Git will write

/** What a path becomes. `GONE` is a path Git removes; an empty `oid` is one not known here. */
interface Write { readonly mode: string; readonly oid: string }
type Writes = Map<string, Write>
const GONE = '000000'
const LINK = '160000'

/** A path written more than once on the way: a file there matters more than a submodule, and that more than nothing. */
const weight = ({ mode }: Write): number => mode === GONE ? 0 : mode === LINK ? 1 : 2
const note = (to: Writes, path: string, write: Write): void => {
  const before = to.get(path)
  if (!before || weight(write) >= weight(before)) to.set(path, write)
}
const add = (to: Writes, from: Writes): void => { for (const [path, write] of from) note(to, path, write) }

const RAW = ['--raw', '--no-abbrev', '--no-renames', '-z'] as const

/** Reads raw comparisons, keeping the side Git will write. */
const compared = async (root: string, args: readonly string[], side: 'old' | 'new'): Promise<Writes> => {
  const writes: Writes = new Map()
  const at = side === 'old' ? 0 : 1
  let entry: string[] | null = null
  await listGit(root, args, field => {
    if (!entry) { if (field) entry = field.slice(1).split(' '); return }
    // A conflicted path is compared with nothing, so what it becomes is unknown.
    const unknown = entry[4] === 'U' && entry[at] === GONE
    note(writes, field, unknown ? { mode: '100644', oid: '' } : { mode: entry[at]!, oid: entry[at + 2]! })
    entry = null
  })
  return writes
}

const treeOf = async (root: string, tree: string, keep: (mode: string) => boolean = () => true): Promise<Writes> => {
  const writes: Writes = new Map()
  await listGit(root, ['ls-tree', '-r', '-z', tree], entry => {
    const found = /^(\d+) \w+ ([0-9a-f]+)\t([\s\S]+)$/.exec(entry)
    if (found && keep(found[1]!)) writes.set(found[3]!, { mode: found[1]!, oid: found[2]! })
  })
  return writes
}
const linksOf = (root: string, tree: string): Promise<Writes> => treeOf(root, tree, mode => mode === LINK)

const between = (root: string, from: string | null, to: string): Promise<Writes> => from === null
  ? treeOf(root, to)
  : compared(root, ['diff-tree', '-r', '--no-commit-id', ...RAW, '--ignore-submodules=none', from, to, '--'], 'new')

/** The reset that aborts a merge, or a submodule's move: every path the index has otherwise. */
const switched = (root: string, tree: string): Promise<Writes> =>
  compared(root, ['diff-index', '--cached', ...RAW, '--ignore-submodules=none', tree, '--'], 'old')

/** Tracked paths whose files changed, by the stored times alone: no filter is started. */
const changed = async (root: string, only: string): Promise<Writes> =>
  compared(root, [...await gitFiltersOff(root), 'diff-files', ...RAW, `--diff-filter=${only}`, '--ignore-submodules=dirty', '--'], 'old')

/** A hard reset writes those too, and each tracked file that is gone, is of another kind, or that Git was told to take as unchanged. */
const resetTo = async (root: string, tree: string, index: Index): Promise<Writes> => {
  const writes = await switched(root, tree)
  for (const [path, write] of await changed(root, 'DTU')) if (!writes.has(path)) writes.set(path, write)
  for (const [path, entry] of index.assumed) if (!writes.has(path)) writes.set(path, entry)
  return writes
}

const ancestor = async (root: string, from: string, to: string): Promise<boolean> =>
  git(root, ['merge-base', '--is-ancestor', from, to]).then(() => true, unless1(false))

/** Whether this is a clone made with `--filter`, which has some contents only at its remote. */
const leavesOut = (root: string): Promise<boolean> =>
  git(root, ['config', '--get-regexp', String.raw`^(extensions\.partialclone|remote\..*\.(promisor|partialclonefilter))$`]).then(() => true, () => false)

const headOf = (root: string): Promise<string | null> =>
  git(root, ['rev-parse', '-q', '--verify', 'HEAD']).then(out => out.trim(), unless1(null))

/** Settings with which Git may settle in earnest what conflicts in the preview, each with the one value that changes nothing. */
const SETTLING: readonly (readonly [key: string, harmless: RegExp])[] = [
  ['merge.renormalize', /^(?:false|no|off|0|)$/i],
  // A preview merges by `histogram` whatever this says, and a rebase does not.
  ['diff.algorithm', /^histogram$/i],
  ['pull.twohead', /^ort$/],
  ['rebase.backend', /^merge$/],
]

/** Where a file is once every link is followed, also one that is not there yet; null for a link to such a one. */
const placeOf = async (file: string): Promise<string | null> => {
  const real = await realpath(file).catch(absent)
  if (real) return real
  if (await lstat(file).catch(absent)) return null
  const above = await placeOf(dirname(file))
  return above && join(above, basename(file))
}

/** Whether Git reads attributes, a `merge` one perhaps, from a file the checkout itself holds: that changes on the way. */
const attributesWithin = async (root: string): Promise<boolean> => {
  const top = await realpath(root)
  for (const args of [['var', 'GIT_ATTR_GLOBAL'], ['rev-parse', '--path-format=absolute', '--git-path', 'info/attributes']]) {
    // Git before 2.41 cannot say which file it is.
    const named = await git(root, args).then(out => out.replace(/\r?\n$/, ''), () => null)
    if (!named) return true
    const place = await placeOf(resolve(root, named))
    if (!place) return true
    const from = relative(top, place)
    const [first = ''] = from.split(/[\\/]/)
    if (first !== '..' && !isAbsolute(from) && !isGitFolder(first)) return true
  }
  return false
}

/**
 * Whether a conflict in the preview may be none in earnest, so that Git goes on
 * to the steps after it. A preview merges as Git does but for this: no driver
 * of the person's, none of `SETTLING`, and the attributes the checkout has now.
 * Clean and smudge filters, and a resolution Git remembers (`rerere`), settle
 * nothing: Git stops there all the same.
 */
const maySettle = async (root: string, writes: Writes): Promise<boolean> => {
  for (const path of writes.keys()) if (fold(basename(path)) === '.gitattributes') return true
  const listed = await git(root, ['config', '-z', '--get-regexp', `^(${SETTLING.map(([key]) => key.replace('.', String.raw`\.`)).join('|')})$`]).catch(unless1(''))
  for (const setting of listed.split('\0').filter(Boolean)) {
    const [key, value] = setting.split('\n')
    // A name without a value says yes.
    if (value === undefined || !SETTLING.find(([name]) => name === key)?.[1].test(value)) return true
  }
  return attributesWithin(root)
}

/**
 * Merges tried in Git's object store alone, to learn every path the real one
 * writes: a file can land where this side renamed its folder to. No filter and
 * no merge driver is started; a file one of them would merge counts as
 * conflicting, which writes the same path.
 *
 * Two things come out beside the paths. `besides` has each file that met a
 * folder of its name, which Git moves to a name of its own making (`thing~` and
 * words that differ from one verb to the next). And `unsure` says that a step
 * could not be told: this Git is too old to preview, or the step comes after one
 * that conflicted here and may not in earnest (`settle`). `sides` are then the
 * changes whose renamed folders a file may be moved into. With `apart`, the tries
 * are not steps of one line, so a conflict in one says nothing of the next.
 */
const previewer = async (root: string, apart = false) => {
  const drivers = await gitMergeDriversOff(root)
  const off = [...await gitFiltersOff(root), ...drivers, '-c', 'merge.renormalize=false']
  const [, major, minor] = /(\d+)\.(\d+)/.exec(await git(root, ['version'])) ?? []
  const takesTrees = Number(major) > 2 || (Number(major) === 2 && Number(minor) >= 45)
  const besides = new Set<string>()
  const sides: (readonly [from: string, to: string])[] = []
  let unsure = false
  let conflicted = false
  /** What each step after a conflict writes, if Git gets there. */
  const later: Writes[] = []
  /** Where the preview is no guide, every path of a change, and each folder above it, may be the one that met its like. */
  const guess = (writes: Writes): void => {
    unsure = true
    for (const path of writes.keys()) {
      for (let at = path; at !== '.' && !besides.has(at); at = dirname(at)) besides.add(at)
    }
  }
  /** A tree to go on from. Git before 2.45 previews only commits, so there it goes under one nothing refers to. */
  const commit = async (tree: string): Promise<string> => takesTrees ? tree :
    (await git(root, ['-c', 'user.name=HarnessDesk', '-c', 'user.email=preview@example.invalid', 'commit-tree', tree, '-m', 'preview'])).trim()
  /** The tree `to` merged onto `onto` leaves, and what that writes; null when this Git cannot say. */
  const merge = async (onto: string, to: string, base?: string): Promise<{ readonly tree: string; readonly writes: Writes } | null> => {
    const follows = conflicted
    let tree: string | undefined
    try {
      await listGit(root, [...off, 'merge-tree', '--write-tree', '--allow-unrelated-histories', '--name-only', '--no-messages', '-z',
        ...(base ? ['--merge-base', base] : []), onto, to], field => { tree ??= field })
    } catch (error) {
      const failed = error as { code?: unknown; stderr?: string }
      if (failed.code === 129 && /unknown option [`'](?:write-tree|allow-unrelated-histories|merge-base|no-messages)['`]/.test(failed.stderr ?? '')) return null
      if (failed.code !== 1 || previewUnread(failed.stderr)) throw new Stop(MERGE_PREVIEW_FAILURE, { cause: error })
      conflicted = true
    }
    if (!tree || !isSha(tree)) throw new Stop(MERGE_PREVIEW_FAILURE)
    const writes = await between(root, onto, tree)
    // Git names the side by the words it was given, with each slash an underscore.
    const labels = [onto, to].map(side => `~${side.replaceAll('/', '_')}`)
    for (const path of writes.keys()) {
      const plain = path.replace(/_\d+$/, '')
      const label = labels.find(one => path.endsWith(one)) ?? labels.find(one => plain.endsWith(one))
      if (label) besides.add((path.endsWith(label) ? path : plain).slice(0, -label.length))
    }
    if (follows) later.push(writes)
    if (unsure) guess(writes)
    return { tree, writes }
  }
  /** Once every step is tried, with all they write: Git stops at a conflict, unless something may settle it. */
  const settle = async (all: Writes): Promise<void> => {
    if (later.length === 0) return
    if (apart || drivers.length > 0 || await maySettle(root, all)) for (const writes of later) guess(writes)
  }
  /** One commit's change (`base` to `to`) brought onto `onto`: what that writes, and what it leaves. */
  const change = async (onto: string, to: string, base: string): Promise<{ writes: Writes; tip: string }> => {
    sides.push([base, to])
    const tried = await merge(onto, to, base)
    if (tried) return { writes: tried.writes, tip: await commit(tried.tree) }
    const writes = await between(root, base, to)
    guess(writes)
    return { writes, tip: onto }
  }
  const nothing = (like: string): Promise<string> =>
    commit(like.length === 64 ? '6ef19b41225c5369f1c104d45d8d85efa9b057b53b14b4b9b939dd74decc5321' : '4b825dc642cb6eb9a060e54bf8d69288fbee4904')
  return { merge, change, commit, nothing, guess, settle, besides, sides, unsure: () => unsure }
}
type Preview = Awaited<ReturnType<typeof previewer>>

/** The folders a change renamed others to or moved them into, the highest of each. A file added to the old one may be moved there. */
const renamedTo = async (root: string, sides: Preview['sides']): Promise<Set<string>> => {
  const folders = new Set<string>()
  // Barely alike is enough, however many there are: what stands in the way of a file must not depend on it.
  // Git itself wants half, and then pairs some files otherwise, so its own pairs are read as well.
  for (const alike of ['-M10%', '-M50%']) for (const [from, to] of sides) {
    let entry: string[] = []
    await listGit(root, ['diff-tree', '-r', '--no-commit-id', '--raw', '-z', alike, '-l0', '--diff-filter=R', from, to, '--'], field => {
      entry.push(field)
      if (entry.length < 3) return
      const [before, after] = [dirname(entry[1]!), dirname(entry[2]!)].map(folder => folder === '.' ? [] : folder.split('/')) as [string[], string[]]
      entry = []
      while (before.length > 0 && before.at(-1) === after.at(-1)) { before.pop(); after.pop() }
      // Nothing left before: the folder moved into another, which is what is left after.
      if (before.length > 0 || after.length > 0) folders.add(after.join('/'))
    })
  }
  return folders
}

// ------------------------------------------------------ what is on the disk

/** One spelling for the names a disk may take for one: composed or not, capitals or not, a letter written as two. */
const fold = (path: string): string => path.normalize('NFD').toLowerCase().toUpperCase().toLowerCase()

/** What Git holds as its own. `hidden` is an entry whose edits Git was told not to look for. */
interface Entry extends Write { readonly hidden: boolean }
interface Index {
  readonly get: (path: string) => Entry | undefined
  /** The entry the file at `path` belongs to, also when the index spells its name otherwise. */
  readonly at: (path: string, found: Stats) => Promise<Entry | undefined>
  /** The entries `git update-index --assume-unchanged` marked, which a hard reset writes over all the same. */
  readonly assumed: ReadonlyMap<string, Entry>
}
const readIndex = async (root: string, edited?: Writes): Promise<Index> => {
  const entries = new Map<string, Entry>()
  const assumed = new Map<string, Entry>()
  await listGit(root, ['ls-files', '-v', '--stage', '-z'], field => {
    const tab = field.indexOf('\t')
    if (tab < 0) return
    const path = field.slice(tab + 1)
    const [tag, mode, oid] = field.slice(0, tab).split(' ')
    const entry = { mode: mode!, oid: oid!, hidden: /^[a-zS]$/.test(tag!) || edited?.has(path) === true }
    entries.set(path, entry)
    if (/^[a-z]$/.test(tag!)) assumed.set(path, entry)
  })
  let folded: Map<string, string[]> | undefined
  const at = async (path: string, found: Stats): Promise<Entry | undefined> => {
    const exact = entries.get(path)
    if (exact) return exact
    if (!folded) {
      folded = new Map()
      for (const name of entries.keys()) folded.set(fold(name), [...folded.get(fold(name)) ?? [], name])
    }
    for (const other of folded.get(fold(path)) ?? []) {
      const same = await lstat(join(root, other)).catch(absent)
      if (same && same.ino === found.ino && same.dev === found.dev) return entries.get(other)
    }
    return undefined
  }
  return { get: path => entries.get(path), at, assumed }
}

/** The largest file read to find that it is still what the index has. */
const COMPARED = 16 * 1024 * 1024
const holds = async (file: string, found: Stats, { mode, oid }: Write): Promise<boolean> => {
  if (!oid || found.size > COMPARED || found.isSymbolicLink() !== (mode === '120000')) return false
  if (!found.isSymbolicLink() && !found.isFile()) return false
  const content = found.isSymbolicLink() ? Buffer.from(await readlink(file)) : await readFile(file)
  return createHash(oid.length === 64 ? 'sha256' : 'sha1').update(`blob ${content.length}\0`).update(content).digest('hex') === oid
}

const isGitFolder = (name: string): boolean => name.toLowerCase() === '.git'

/**
 * Each file under `folder` that Git did not put there. A submodule answers
 * with its own index; any other repository is the person's, all of it.
 */
async function* ownWithin(root: string, index: Index, folder: string): AsyncGenerator<string> {
  const entries = await readdir(join(root, folder), { withFileTypes: true })
  const repository = folder !== '' && entries.some(entry => isGitFolder(entry.name))
  if (repository && index.get(folder)?.mode === LINK) {
    const inside = join(root, folder)
    for await (const path of ownWithin(inside, await readIndex(inside, await changed(inside, 'MTU')), '')) yield `${folder}/${path}`
    return
  }
  for (const entry of entries) {
    const path = folder ? `${folder}/${entry.name}` : entry.name
    if (isGitFolder(entry.name)) {
      if (repository || entry.isDirectory()) yield path
    } else if (entry.isDirectory()) yield* ownWithin(root, index, path)
    else {
      const found = await lstat(join(root, path)).catch(absent)
      const tracked = found && await index.at(path, found)
      if (found && (!tracked || tracked.hidden || tracked.mode === LINK)) yield path
    }
  }
}

/** Stops when the preview could not tell every step and a renamed folder holds files of the person's. */
const assertRenamesTold = async (root: string, preview: Preview, index: Index): Promise<void> => {
  if (!preview.unsure()) return
  for (const folder of await renamedTo(root, preview.sides)) {
    if (!(await lstat(join(root, folder)).catch(absent))?.isDirectory()) continue
    for await (const own of ownWithin(root, index, folder)) {
      if (isGitFolder(own)) continue
      const named = folder ? `${folder}/` : basename(root)
      throw new Stop(`Git could not tell whether files of yours in ${named} would be overwritten: another folder was renamed to it, or moved into it, on the way. Move your own files out of ${named} before trying again. No checkout files were changed.`)
    }
  }
}

const LOOKS_AT_ONCE = 32

/**
 * The person's files standing where Git will write, named as the disk spells
 * them. `stashed` is the reset inside a stash, which has just put the file at
 * such a path in the stash, so only other files are lost. `besides` are names
 * Git may add `~` and words of its own to: whatever begins that way is in the way.
 */
const standing = async (root: string, writes: Writes, index: Index, how: {
  readonly stashed?: boolean
  readonly besides?: ReadonlySet<string>
} = {}): Promise<Set<string>> => {
  const names = new Set<string>()
  const looked = new Map<string, Promise<Stats | null>>()
  const look = (path: string): Promise<Stats | null> => {
    let found = looked.get(path)
    if (!found) looked.set(path, found = lstat(join(root, path)).catch(absent))
    return found
  }
  const listed = new Map<string, Promise<ReadonlySet<string>>>()
  const list = (folder: string): Promise<ReadonlySet<string>> => {
    let all = listed.get(folder)
    if (!all) listed.set(folder, all = readdir(join(root, folder)).then(names => new Set(names), error => new Set(absent(error) ?? [])))
    return all
  }
  const name = async (path: string): Promise<void> => {
    const [folder, last] = [dirname(path), basename(path)]
    const all = await list(folder)
    const spelled = all.has(last) ? last : [...all].find(one => fold(one) === fold(last)) ?? last
    names.add(folder === '.' ? spelled : `${folder}/${spelled}`)
  }
  const at = async (path: string, write: Write): Promise<void> => {
    for (let end = path.indexOf('/'); end > 0; end = path.indexOf('/', end + 1)) {
      const above = path.slice(0, end)
      const found = await look(above)
      if (!found) return
      if (found.isDirectory()) continue
      const entry = await index.at(above, found)
      if (write.mode !== GONE && (!entry || entry.mode === LINK)) await name(above)
      return
    }
    const found = await lstat(join(root, path)).catch(absent)
    if (!found) return
    if (found.isDirectory()) {
      // A submodule's folder is `submodules`' to look into.
      if (write.mode !== GONE && write.mode !== LINK) for await (const own of ownWithin(root, index, path)) names.add(own)
      return
    }
    const entry = await index.at(path, found)
    if (entry && entry.mode !== LINK && !entry.hidden) return
    if (!entry?.hidden) {
      if (write.mode === GONE) return
      if (how.stashed && write.mode !== LINK && !entry) return
    } else if (await holds(join(root, path), found, entry)) return
    // Also when it holds the very content Git would write: Git takes it for its own then, and an undo removes it.
    await name(path)
  }
  const all = [...writes]
  for (let from = 0; from < all.length; from += LOOKS_AT_ONCE) {
    await Promise.all(all.slice(from, from + LOOKS_AT_ONCE).map(([path, write]) => at(path, write)))
  }
  for (const path of how.besides ?? []) {
    const [folder, start] = [dirname(path), fold(`${basename(path)}~`)]
    for (const one of await list(folder)) {
      if (!fold(one).startsWith(start) || fold(one) === start) continue
      const beside = folder === '.' ? one : `${folder}/${one}`
      const found = await look(beside)
      if (found?.isDirectory()) for await (const own of ownWithin(root, index, beside)) names.add(own)
      else if (found) {
        const entry = await index.at(beside, found)
        if (!entry || entry.hidden) names.add(beside)
      }
    }
  }
  return names
}

/**
 * The same look inside each submodule Git will move to where `links` has it.
 * Git guards none of an ignored file, a submodule's least of all. One without
 * the commit is left to Git, which cannot move it either.
 */
const submodules = async (root: string, links: Writes, index: Index, hard = false): Promise<Set<string>> => {
  const names = await standing(root, links, index)
  for (const [path, { oid }] of links) {
    const inside = join(root, path)
    if (!(await lstat(inside).catch(absent))?.isDirectory()) continue
    if (!await lstat(join(inside, '.git')).catch(absent)) {
      for await (const own of ownWithin(root, index, path)) names.add(own)
      continue
    }
    if (!await hasCommit(inside, oid)) continue
    const inner = await readIndex(inside)
    for (const name of [
      ...await standing(inside, await (hard ? resetTo(inside, oid, inner) : switched(inside, oid)), inner),
      ...await submodules(inside, await linksOf(inside, oid), inner, hard),
    ]) names.add(`${path}/${name}`)
  }
  return names
}

const hasCommit = (root: string, commit: string): Promise<boolean> =>
  git(root, ['cat-file', '-e', `${commit}^{commit}`]).then(() => true, () => false)

/** Whether the person has Git move submodules along with the project (`submodule.recurse`). */
export const recursesSubmodules = (root: string): Promise<boolean> =>
  git(root, ['config', '--bool', '--get', 'submodule.recurse']).then(out => out.trim() === 'true', unless1(false))

/** The submodules `tree` has, each with where it is now; one not checked out is left out. */
export const submodulePlaces = async (root: string, tree: string): Promise<Map<string, { readonly wanted: string; readonly at: string | null }>> => {
  const places = new Map<string, { wanted: string; at: string | null }>()
  for (const [path, { oid }] of await linksOf(root, tree)) {
    if (await lstat(join(root, path, '.git')).catch(absent)) places.set(path, { wanted: oid, at: await headOf(join(root, path)) })
  }
  return places
}

/** Has `fetch` bring each commit a submodule lacks and is about to move to; stops when one cannot be had. */
type FetchCommit = (submodule: string, commit: string) => Promise<void>
const bringCommits = async (root: string, tree: string, fetch: FetchCommit): Promise<void> => {
  for (const [path, { oid }] of await linksOf(root, tree)) {
    const inside = join(root, path)
    if (!await lstat(join(inside, '.git')).catch(absent)) continue
    if (!await hasCommit(inside, oid)) {
      await fetch(inside, oid)
      if (!await hasCommit(inside, oid)) throw new Stop(`The submodule ${path} does not have the commit this project needs. No checkout files were changed.`)
    }
    await bringCommits(inside, oid, fetch)
  }
}

// ------------------------------------------------------------- the refusals

const topOf = async (cwd: string): Promise<string> => (await git(cwd, ['rev-parse', '--show-toplevel'])).replace(/\r?\n$/, '')

/** The first of them by name, and how many more. */
const firstOf = (names: readonly string[]): string => {
  const more = names.length - GIT_REASON_NAMES
  return `${names.slice(0, GIT_REASON_NAMES).join(', ')}${more > 0 ? ` and ${more} more` : ''}`
}

/** The refusal's sentence. */
const inTheWay = (root: string, names: readonly string[]): string => `Files in ${basename(root)} would be overwritten: ${firstOf(names)}.`

const read = async (cwd: string, find: (root: string) => Promise<Iterable<string>>): Promise<{ root: string; names: string[] }> => {
  try {
    const root = await topOf(cwd)
    return { root, names: [...await find(root)].sort() }
  } catch (error) {
    if (error instanceof Stop && error.message !== MERGE_PREVIEW_FAILURE) throw error
    if (await leavesOut(cwd)) throw new Error(LEFT_OUT, { cause: error })
    throw error instanceof Stop ? error : new Error(CHECK_FAILURE, { cause: error })
  }
}

/** Stops, naming the files, when `find` finds any; stops as well when it cannot tell. */
const stopFor = async (cwd: string, find: (root: string) => Promise<Iterable<string>>): Promise<void> => {
  const { root, names } = await read(cwd, find)
  if (names.length > 0) throw new Error(`${inTheWay(root, names)} Move them before trying again.`)
}

/** Before a plain switch to each of `revisions`, with the submodules Git moves along. */
export const assertIgnoredFilesPreserved = (cwd: string, revisions: readonly string[]): Promise<void> => stopFor(cwd, async root => {
  const names = new Set<string>()
  const recurse = await recursesSubmodules(root)
  for (const revision of revisions) {
    // Git writes what differs from HEAD, and refuses staged work of its own accord.
    const writes = await between(root, await headOf(root), revision)
    const index = await readIndex(root)
    for (const name of await standing(root, writes, index)) names.add(name)
    if (!recurse) continue
    for (const name of await submodules(root, new Map([...writes].filter(([, { mode }]) => mode === LINK)), index)) names.add(name)
  }
  return names
})

/**
 * Before something is given up for a switch to `revision`: Git refuses the
 * switch for the person's own edits to what differs there, so they are looked
 * for first. A path counts with the folders above it and the files under it,
 * and also where Git might still go ahead (a deleted file, a staged edit the
 * same as the branch's): this one rather refuses once too often.
 */
export const assertEditsLeaveRoom = async (cwd: string, revision: string, branch: string): Promise<void> => {
  let conflicts: string[] = []
  const { root, names } = await read(cwd, async root => {
    const edits = parsePorcelain(await git(root, ['status', '--porcelain=v1', '-z', '--untracked-files=no', `--ignore-submodules=${await recursesSubmodules(root) ? 'none' : 'dirty'}`]))
    conflicts = edits.filter(({ index, worktree }) => /U|AA|DD/.test(`${index}${worktree}`)).map(({ path }) => path)
    const written = new Set<string>(), above = new Set<string>()
    const foldersOf = (path: string): string[] => path.split('/').slice(1).map((_, depth) => path.split('/').slice(0, depth + 1).join('/'))
    for (const path of (await between(root, await headOf(root), revision)).keys()) {
      written.add(fold(path))
      for (const folder of foldersOf(fold(path))) above.add(folder)
    }
    return new Set(edits.flatMap(({ path, origin }) => origin === null ? [path] : [origin, path])
      .filter(path => written.has(fold(path)) || above.has(fold(path)) || foldersOf(fold(path)).some(folder => written.has(folder))))
  })
  if (conflicts.length) throw new Error(`${basename(root)} has conflicts to settle first, in ${firstOf(conflicts)}, so nothing moved.`)
  if (names.length) throw new Error(`${basename(root)} has uncommitted changes in ${firstOf(names)}, which ${branch} changed too, so nothing moved. Commit or stash them there first.`)
}

/**
 * What an automatic stash sets aside, made as Git will make it; null when
 * there is nothing. Git puts every tracked file back after it, so what that
 * writes is looked at with the rest.
 */
const setAside = async (root: string): Promise<string | null> =>
  await git(root, ['stash', 'create']).then(out => out.trim() || null, (error: unknown) => {
    throw new Stop(`Git could not set your uncommitted changes aside: ${gitReason(error)}. No checkout files were changed.`)
  })

const baseOf = async (root: string, one: string, other: string): Promise<string> =>
  (await git(root, ['merge-base', one, other]).catch(unless1(''))).trim()

/** The paths written when `stash` comes back onto each of `onto`. */
const comingBack = async (preview: Preview, stash: string, onto: readonly string[]): Promise<Writes> => {
  const writes: Writes = new Map()
  for (const tip of onto) add(writes, (await preview.change(tip, stash, `${stash}^1`)).writes)
  return writes
}

/** The look at all that a preview found, after a reset that sets local edits aside first when `aside` holds them. */
const inTheWayOf = async (root: string, preview: Preview, writes: Writes, head = '', aside: string | null = null): Promise<Set<string>> => {
  await preview.settle(writes)
  const index = await readIndex(root)
  const reset = aside ? await resetTo(root, head, index) : new Map() as Writes
  const names = new Set([
    ...await standing(root, reset, index, { stashed: true }),
    ...await standing(root, writes, index, { besides: preview.besides }),
  ])
  if (names.size === 0) await assertRenamesTold(root, preview, index)
  return names
}

/**
 * Before a merge of `revisions` into what is checked out. `fetch` is given when
 * submodules follow the result: their commits come first, and the look last.
 */
export const assertMergeKeepsFiles = (cwd: string, revisions: readonly string[], how: {
  readonly stashes: boolean
  /** The person's settings pick another strategy, which may not follow a rename as the preview does. */
  readonly otherStrategy?: boolean
  readonly fetch?: FetchCommit
}): Promise<void> => stopFor(cwd, async root => {
  const head = await headOf(root)
  const fresh: string[] = []
  for (const revision of revisions) if (!head || !await ancestor(root, revision, head)) fresh.push(revision)
  if (fresh.length === 0 && !how.fetch) return []
  const preview = await previewer(root, fresh.length > 1)
  const writes: Writes = new Map()
  const results: string[] = []
  for (const revision of fresh) {
    const parted = head && fresh.length === 1 && !await ancestor(root, head, revision)
    const tried = parted ? await preview.merge(head, revision) : null
    if (tried) add(writes, tried.writes)
    if (!tried || how.otherStrategy) {
      const plain = await between(root, head, revision)
      add(writes, plain)
      if (parted) preview.guess(plain)
    }
    const base = parted ? await baseOf(root, head, revision) : ''
    if (base) preview.sides.push([base, head!], [base, revision])
    results.push(tried ? await preview.commit(tried.tree) : revision)
  }
  const aside = how.stashes && head && fresh.length > 0 ? await setAside(root) : null
  if (aside) add(writes, await comingBack(preview, aside, results))
  const result = results[0] ?? head
  if (how.fetch && result) await bringCommits(root, result, how.fetch)
  const names = await inTheWayOf(root, preview, writes, head ?? '', aside)
  if (how.fetch && result) for (const name of await submodules(root, await linksOf(root, result), await readIndex(root))) names.add(name)
  return names
})

/** Before the submodules move to where HEAD has them, as the end of a pull. */
export const assertSubmodulesKeepFiles = (cwd: string, fetch: FetchCommit): Promise<void> => stopFor(cwd, async root => {
  await bringCommits(root, 'HEAD', fetch)
  return submodules(root, await linksOf(root, 'HEAD'), await readIndex(root))
})

/**
 * Before a rebase onto `revision`: each commit is replayed in turn, for a step
 * can write a path neither tip has. Answers with every place it may write.
 */
export const assertRebaseKeepsFiles = async (cwd: string, revision: string, how: { readonly stashes: boolean; readonly remakesMerges: boolean }): Promise<readonly string[]> => {
  const writes: Writes = new Map()
  await stopFor(cwd, async root => {
    const head = await headOf(root)
    if (!head) return []
    const preview = await previewer(root)
    const merges = (await git(root, ['rev-list', '--merges', '-1', `${revision}..${head}`])).trim() !== ''
    let tip = head
    // A line of commits already on top of it stays exactly where it is.
    if (merges || !await ancestor(root, revision, head)) {
      if (merges && how.remakesMerges) {
        throw new Stop('This branch has merges that rebase.rebaseMerges makes again, and which files that writes cannot be told before it runs. Rebase it in a terminal. No checkout files were changed.')
      }
      add(writes, await between(root, head, revision))
      tip = revision
      const base = await baseOf(root, revision, head)
      if (base) preview.sides.push([base, revision])
      // Leaving out what is upstream already compares contents, so these two may fetch what a clone left out.
      const replayed = ['--no-show-signature', '--right-only', '--cherry-pick', '--no-merges', `${revision}...${head}`, '--']
      const commits: string[] = []
      await listGit(root, ['log', '--reverse', '--topo-order', '--format=%H %P', '-z', ...replayed], line => { if (line) commits.push(line) })
      // The older way of a rebase (`rebase.backend`) follows no renamed folder: there each commit writes its own paths.
      if (commits.length > 0) add(writes, await compared(root, ['log', '--root', '--format=', ...RAW, '--ignore-submodules=none', ...replayed], 'new'))
      for (const line of commits) {
        const [commit, parent] = line.split(' ')
        const step = await preview.change(tip, commit!, parent || await preview.nothing(commit!))
        add(writes, step.writes)
        tip = step.tip
      }
    }
    const aside = how.stashes ? await setAside(root) : null
    if (aside) add(writes, await comingBack(preview, aside, [tip]))
    return inTheWayOf(root, preview, writes, head, aside)
  })
  return [...writes.keys()]
}

/**
 * Before one change, `from` to `to`, is brought onto what is checked out: a
 * cherry-pick, a revert, or a stash with the new files it holds (`untracked`).
 */
export const assertChangeKeepsFiles = (cwd: string, from: string | null, to: string, untracked?: string): Promise<void> => stopFor(cwd, async root => {
  const preview = await previewer(root)
  // Staged work is part of what a stash is applied onto; Git refuses one over a conflict by itself.
  const staged = await git(root, ['write-tree']).then(out => preview.commit(out.trim()), () => 'HEAD')
  const { writes } = await preview.change(staged, to, from ?? await preview.nothing(to))
  if (from) preview.sides.push([from, staged])
  if (untracked) add(writes, await treeOf(root, untracked))
  return inTheWayOf(root, preview, writes)
})

/** Before the hard reset a stash ends in. What the stash itself takes, plain new files among it, is not lost. */
export const assertStashKeepsFiles = (cwd: string): Promise<void> => stopFor(cwd, async root => {
  const index = await readIndex(root)
  const names = await standing(root, await resetTo(root, 'HEAD', index), index, { stashed: true })
  if (names.size === 0) return names
  const taken = new Set<string>()
  await listGit(root, ['ls-files', '--others', '--exclude-standard', '-z'], path => { taken.add(path.normalize('NFC')) })
  return [...names].filter(name => !taken.has(name.normalize('NFC')))
})

/** Before a merge ends. One that set local edits aside before it began brings them back then, over whatever stands there. */
export const assertMergeEndKeepsFiles = (cwd: string, end: 'commit' | 'abort'): Promise<void> => stopFor(cwd, async root => {
  const stash = await git(root, ['rev-parse', '-q', '--verify', 'MERGE_AUTOSTASH']).then(out => out.trim(), unless1(null))
  const writes = end === 'abort' ? await switched(root, 'HEAD') : new Map() as Writes
  const preview = await previewer(root)
  if (stash) {
    const onto = end === 'abort' ? 'HEAD' : await preview.commit((await git(root, ['write-tree'])).trim())
    add(writes, await comingBack(preview, stash, [onto]))
    preview.sides.push([`${stash}^1`, onto])
  }
  const names = await inTheWayOf(root, preview, writes)
  if (end === 'abort' && await recursesSubmodules(root)) for (const name of await submodules(root, await linksOf(root, 'HEAD'), await readIndex(root))) names.add(name)
  return names
})

/** Before putting tracked files back from the index. `leaving` are paths the same action moves away first. */
export const assertRestoreKeepsFiles = (root: string, paths: readonly string[], leaving: ReadonlySet<string>): Promise<void> => stopFor(root, async top => {
  const index = await readIndex(top)
  const gone = new Set([...leaving].map(path => path.normalize('NFC')))
  const names = await standing(top, new Map(paths.map(path => [path, index.get(path) ?? { mode: '100644', oid: '' }])), index)
  return [...names].filter(name => !gone.has(name.normalize('NFC')))
})

/** A refusal the person can overrule: `seen` stands for exactly `files`, as they were. */
export class IgnoredFilesInTheWayError extends Error {
  readonly wireCode = 'ignoredFilesInTheWay'
  constructor(message: string, readonly wireData: { readonly seen: string; readonly files: readonly string[] }) {
    super(message)
    this.name = 'IgnoredFilesInTheWayError'
  }
}

/** A file as it is now: which, how large, and when it last changed. A folder is all that it holds. */
const asItIs = async (path: string): Promise<string> => {
  const found = await lstat(path).catch(absent)
  if (!found) return 'gone'
  if (!found.isDirectory()) return [found.ino, found.size, found.mtimeMs, found.ctimeMs].join(':')
  const within = createHash('sha256')
  for (const name of (await readdir(path)).sort()) within.update(`${name}\0${await asItIs(join(path, name))}\0`)
  return within.digest('hex')
}

/** Before a hard reset, which has no guard in Git at all. `agreed` is the `seen` of the refusal the person said yes to. */
export const assertHardResetAgreed = async (cwd: string, revision: string, agreed?: string): Promise<void> => {
  const seen = createHash('sha256').update(revision)
  const { root, names } = await read(cwd, async root => {
    const index = await readIndex(root)
    const names = await standing(root, await resetTo(root, revision, index), index)
    if (await recursesSubmodules(root)) for (const name of await submodules(root, await linksOf(root, revision), index, true)) names.add(name)
    for (const name of [...names].sort()) seen.update(`\0${name}\0${await asItIs(join(root, name))}`)
    return names
  })
  if (names.length === 0) return
  const now = seen.digest('hex')
  if (now !== agreed) throw new IgnoredFilesInTheWayError(inTheWay(root, names), { seen: now, files: names })
}

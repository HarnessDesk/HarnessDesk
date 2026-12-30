import { createHash, randomBytes } from 'node:crypto'
import { utimes, writeFile, type FileHandle } from 'node:fs/promises'
import { join, resolve } from 'node:path'

import type { PartlyInGit, WorktreeCommit } from '@harnessdesk/protocol'
import type { CheckoutReader } from './git-read.js'
import { lstat, open, readdir, readFile } from './plain-fs.js'
import { HistoryUnread, worktreeEntryOf } from './worktree-entry.js'

/**
 * Whether a checkout would write a worktree again as it is.
 *
 * Git calls a file clean when what it would commit is what it has. A filter of
 * the person's own can leave a part out of that (the results in a notebook, a
 * password), and so can line ends, an expanded id and another encoding. So the
 * files somebody has written since the checkout are compared with what a
 * checkout writes, converted as Git converts them and without starting a
 * program. A filter that needs its program to write a file gives no answer.
 *
 * The same goes for commits: one that only the worktree's own history names
 * goes with the worktree. Where Git has no such history, it cannot be told.
 */

/** One read of the disk, for a caller that counts them. */
export type Disk = <T>(read: () => Promise<T>) => Promise<T>
export interface TrackedFile { readonly path: string; readonly mode: string; readonly oid: string }
/** From `ls-files --stage`: `<mode> <object> <stage>\t<path>`, after whatever tag stands before it. */
export const trackedFile = (record: string): TrackedFile | null => {
  const [, mode, oid, path] = /^(?:\S )?(\d{6}) ([0-9a-f]+) \d\t(.*)$/s.exec(record) ?? []
  return path === undefined ? null : { path, mode: mode!, oid: oid! }
}

/** In Git's entry: until when nobody but the checkout had written in the folder, by the clock of the disk it is on. */
const WRITTEN = 'harnessdesk-written'

/** Notes that a checkout of ours has just written the last of its files at `path`. */
export const noteWritten = async (path: string): Promise<void> => {
  try {
    const { folder, entry } = await worktreeEntryOf(path), file = join(folder, '.git'), now = new Date()
    await utimes(file, now, now)
    await writeFile(join(entry, WRITTEN), String((await lstat(file, { bigint: true })).ctimeNs))
  } catch { /* Without it every file is compared. */ }
}

export interface Rewritten {
  /** The files a checkout would write another way. */
  readonly changed: readonly string[]
  /** The ones only a program could tell that of. */
  readonly untold: readonly string[]
}

const AT_ONCE = 64
/** So many are compared without asking first which of them Git converts. */
const FEW = 100
/** Leaves out the files with none of these set: what Git has of those is what it writes. */
const CONVERTS = ':(exclude,attr:!filter !ident !working-tree-encoding !text !eol !crlf)'
const converted = async (git: CheckoutReader, files: readonly TrackedFile[]): Promise<readonly TrackedFile[]> => {
  if (git.settings.some(({ key, value }) => key === 'core.autocrlf' && !/^(?:false|no|off|0|)$/i.test(value ?? 'true'))) return files
  const some = new Set((await git.run(['ls-files', '-z', '--', CONVERTS])).split('\0'))
  return files.filter(file => some.has(file.path))
}

export const rewritten = async (git: CheckoutReader, files: readonly TrackedFile[], disk: Disk): Promise<Rewritten> => {
  const noted = await disk(() => readFile(join(git.gitDir, WRITTEN), 'utf8')).catch(() => ''), until = /^\d+$/.test(noted) ? BigInt(noted) : null
  const plain = files.filter(file => file.mode.startsWith('100')), since: TrackedFile[] = [], flipped = new Set<string>()
  for (let at = 0; at < plain.length; at += AT_ONCE) {
    const found = await Promise.all(plain.slice(at, at + AT_ONCE).map(async file => {
      const info = await disk(() => lstat(join(git.root, file.path), { bigint: true })).catch(() => null) // Missing or unreadable is Git's to say.
      // Nobody can set this time back: a rename, a copy put over it or an edit with the old time all move it.
      if (!info?.isFile() || until !== null && info.ctimeNs <= until) return false
      // Git can be told not to look at this either (`core.fileMode`).
      if (process.platform !== 'win32' && (info.mode & 0o100n) !== 0n !== (file.mode === '100755')) flipped.add(file.path)
      return true
    }))
    since.push(...plain.slice(at, at + AT_ONCE).filter((_, index) => found[index]))
  }
  const differ = await differing(git, since.length > FEW ? await converted(git, since) : since, disk)
  const programs = differ.length ? await withPrograms(git, differ) : new Set<string>()
  return { changed: [...new Set([...flipped, ...differ.filter(path => !programs.has(path))])], untold: differ.filter(path => programs.has(path) && !flipped.has(path)) }
}

/**
 * The files Git calls clean though it does not have all that is in them, or
 * null. One that `git status` names as well is left to what is said of that.
 * The id is of these files as they are now: a yes to losing that part of them
 * holds until one of them is written again or another one comes.
 */
export const partlyInGit = async (git: CheckoutReader, disk: Disk): Promise<PartlyInGit | null> => {
  // Those are not opened either: one of them may be unreadable, and its metadata is enough to discard it by.
  const said = new Set(await git.modified()), tracked: TrackedFile[] = []
  await git.fields(['ls-files', '--stage', '-z'], line => { const file = trackedFile(line); if (file && !said.has(file.path)) tracked.push(file) })
  const files = [...(await rewritten(git, tracked, disk)).changed].sort()
  if (!files.length) return null
  const seen = createHash('sha256')
  for (const path of files) {
    const info = await disk(() => lstat(join(git.root, path), { bigint: true })).catch(() => null)
    seen.update(JSON.stringify([path, ...info ? [info.ino, info.mode, info.size, info.mtimeNs, info.ctimeNs].map(String) : []]))
  }
  return { files, id: seen.digest('hex') }
}

/** `cat-file` takes one question on a line, and drops blanks before a name and a line end after it. */
const asksAlone = (path: string): boolean => /\n|^[ \t]|\r$/.test(path)

const PIECE = 256 * 1024
const differing = async (git: CheckoutReader, files: readonly TrackedFile[], disk: Disk): Promise<string[]> => {
  const found: string[] = [], together = files.filter(file => !asksAlone(file.path))
  // Read a piece at a time beside what Git writes: a file can be bigger than the memory there is for it.
  const piece = Buffer.allocUnsafe(PIECE)
  let opened: FileHandle | null = null
  const compare = async (file: TrackedFile) => {
    const there = opened = await disk(() => open(join(git.root, file.path)))
    let at = 0, same = true
    return {
      take: async (part: Buffer): Promise<void> => {
        for (let from = 0; same && from < part.length;) {
          const { bytesRead } = await there.read(piece, 0, Math.min(PIECE, part.length - from), at + from)
          same = bytesRead > 0 && piece.subarray(0, bytesRead).equals(part.subarray(from, from + bytesRead))
          from += bytesRead
        }
        at += part.length
      },
      end: async (): Promise<void> => {
        if (!same || (await there.stat()).size !== at) found.push(file.path)
        opened = null
        await there.close()
      },
    }
  }
  try {
    if (together.length) {
      // The sizes Git can print are those before the conversion, so a line nobody can guess stands between the files.
      const line = randomBytes(16).toString('hex'), between = Buffer.from(`\n${line}\n`)
      let rest: Buffer = Buffer.from('\n'), count = 0, now: Awaited<ReturnType<typeof compare>> | null = null
      await git.stream([...git.programsOff, 'cat-file', `--batch=${line}`, '--buffer', '--filters'], async chunk => {
        rest = Buffer.concat([rest, chunk])
        for (let end = rest.indexOf(between); end >= 0; end = rest.indexOf(between)) {
          await now?.take(rest.subarray(0, end)); await now?.end()
          now = await compare(together[count++]!)
          rest = rest.subarray(end + between.length)
        }
        const known = Math.max(0, rest.length - between.length)
        await now?.take(rest.subarray(0, known))
        rest = rest.subarray(known)
      }, Buffer.from(together.map(({ oid, path }) => `${oid} ${path}\n`).join('')))
      if (!now || count !== together.length || rest.at(-1) !== 10) throw new Error('Git ended its files in the middle.')
      const last = now as Awaited<ReturnType<typeof compare>>
      await last.take(rest.subarray(0, -1)); await last.end()
    }
    for (const file of files) {
      if (!asksAlone(file.path)) continue
      const one = await compare(file)
      await git.stream([...git.programsOff, 'cat-file', '--filters', `--path=${file.path}`, file.oid], one.take)
      await one.end()
    }
  } finally { await (opened as FileHandle | null)?.close() }
  return found
}

/** Of these files, the ones a checkout writes with a program. `cat` is the usual way to say that it writes them as they are. */
const withPrograms = async (git: CheckoutReader, paths: readonly string[]): Promise<ReadonlySet<string>> => {
  const drivers = new Map<string, string>()
  for (const { key, value } of git.settings) {
    const [, name, field] = /^filter\.(.*)\.(smudge|process)$/s.exec(key) ?? []
    if (name !== undefined) drivers.set(`${field} ${name}`, (value ?? '').trim())
  }
  const said = (await git.run(['check-attr', '-z', '--stdin', 'filter'], paths.map(path => `${path}\0`).join(''))).split('\0'), found = new Set<string>()
  for (let at = 0; at + 2 < said.length; at += 3) {
    const smudge = drivers.get(`smudge ${said[at + 2]}`) ?? ''
    if (drivers.get(`process ${said[at + 2]}`) || smudge && smudge !== 'cat') found.add(said[at]!)
  }
  return found
}

/** So many a question names. It counts them all, and a yes is held to all of them. */
export const COMMITS_NAMED = 20
const textAt = (path: string, disk: Disk): Promise<string> => disk(() => readFile(path, 'utf8')).catch((error: NodeJS.ErrnoException) => {
  if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return ''
  throw error
})
const COMMIT = /^[0-9a-f]{40,64}$/
const isCommit = (id: string): boolean => COMMIT.test(id) && !/^0+$/.test(id)
/** Every commit one of Git's logs names. Git writes one from the first commit on, so an empty one has lost what it had. */
const loggedIn = async (path: string, whose: string, disk: Disk): Promise<Set<string>> => {
  const named = new Set((await textAt(path, disk)).split('\n').flatMap(line => /^(\S+) (\S+) /.exec(line)?.slice(1) ?? []).filter(isCommit))
  if (!named.size) throw new HistoryUnread(`Git has no record of the commits ${whose} was at`)
  return named
}
/** What Git writes in an entry beside its log: where the last reset or rebase began, what a stopped merge or cherry-pick brings, and changes it set aside for a moment. */
const NAMED_BESIDE = ['ORIG_HEAD', 'MERGE_HEAD', 'CHERRY_PICK_HEAD', 'MERGE_AUTOSTASH', 'rebase-merge/autostash', 'rebase-apply/autostash']
/** The refs only this worktree has (`refs/worktree`, `refs/bisect`). */
const ownRefs = async (folder: string, disk: Disk): Promise<string[]> => {
  const entries = await disk(() => readdir(folder, { withFileTypes: true })).catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return []; throw error })
  return (await Promise.all(entries.map(entry => entry.isDirectory() ? ownRefs(join(folder, entry.name), disk) : [join(folder, entry.name)]))).flat()
}

/** Of these commits, the ones no branch, tag or remote has, nor any of `kept`: the newest first. A branch that `goes` has nothing. */
const unnamedOf = async (git: CheckoutReader, commits: readonly string[], kept: readonly string[], goes?: string): Promise<string[]> => commits.length
  ? (await git.run(['rev-list', '--ignore-missing', '--not', ...(goes ? [`--exclude=${goes}`] : []), '--branches', '--tags', '--remotes', '--not', '--stdin'],
    [...commits, ...kept.map(id => `^${id}`)].map(id => `${id}\n`).join(''))).split('\n').filter(Boolean) : []

/**
 * The commits that go with the worktree. The history of the branch it is on
 * stays with the branch, so what that names, such as a commit that was made
 * again with better words, does not go, unless the branch goes as well
 * (`branchGoes`). Git is asked only when something is left after that.
 */
export const unnamedCommits = async (git: CheckoutReader, disk: Disk, branchGoes = false): Promise<string[]> => {
  const beside = [...NAMED_BESIDE.map(name => join(git.gitDir, name)), ...await ownRefs(join(git.gitDir, 'refs'), disk)]
  const [own, common, head, ...more] = await Promise.all([loggedIn(join(git.gitDir, 'logs', 'HEAD'), 'it', disk),
    ...['commondir', 'HEAD'].map(name => textAt(join(git.gitDir, name), disk)), ...beside.map(path => textAt(path, disk))]) as [Set<string>, string, string, ...string[]]
  // A merge of several names one on each line.
  for (const id of more.flatMap(text => text.split(/\s+/))) if (isCommit(id)) own.add(id)
  const branch = /^ref: (refs\/heads\/.+)$/m.exec(head)?.[1], kept = new Set<string>()
  // Without a branch, whoever removes the worktree is asked about the commit it is at: another one may hold that too.
  if (!branch) kept.add(head.trim())
  else {
    const log = join(resolve(git.gitDir, common.replace(/\r?\n$/, '')), 'logs', branch)
    if (branchGoes) for (const id of await loggedIn(log, 'its branch', disk)) own.add(id)
    // One that is lost names nothing that would stay.
    else for (const id of await loggedIn(log, 'its branch', disk).catch((error: unknown) => { if (error instanceof HistoryUnread) return []; throw error })) kept.add(id)
  }
  return unnamedOf(git, [...own].filter(id => !kept.has(id)), [...kept], branchGoes ? branch?.slice('refs/heads/'.length) : undefined)
}

/**
 * The commit a worktree on no branch is at, with the branch or tag of the
 * project that has it too: the main checkout's branch first, because that one
 * says most and seldom goes. Null while it is on a branch. What was fetched
 * from elsewhere does not count, since the next fetch can take it away.
 */
export const looseCommit = async (git: CheckoutReader, disk: Disk): Promise<WorktreeCommit | null> => {
  const [head, common] = await Promise.all(['HEAD', 'commondir'].map(name => textAt(join(git.gitDir, name), disk))) as [string, string], commit = head.trim()
  if (!isCommit(commit)) return null
  const refs = (await git.run(['--no-replace-objects', 'for-each-ref', `--contains=${commit}`, '--format=%(refname)', 'refs/heads', 'refs/tags'])).split('\n').filter(Boolean)
  const main = /^ref: (.+)$/m.exec(await textAt(join(resolve(git.gitDir, common.replace(/\r?\n$/, '')), 'HEAD'), disk))?.[1]
  const [, kind, on] = /^refs\/(heads|tags)\/(.+)$/.exec((main && refs.includes(main) ? main : refs[0]) ?? '') ?? []
  return { id: shortCommit(commit), ...(on ? { on } : {}), ...(kind === 'tags' ? { tag: true as const } : {}) }
}

/** The commits of a repository of its own, such as a submodule's, that are on no branch it fetched. Where only a part of a history was fetched, that ends in commits that were. */
export const unpushedCommits = async (git: CheckoutReader, disk: Disk): Promise<string[]> => {
  const head = await loggedIn(join(git.gitDir, 'logs', 'HEAD'), 'a submodule of it', disk)
  const logs = await Promise.all((await ownRefs(join(git.gitDir, 'logs', 'refs'), disk)).map(log => textAt(log, disk)))
  const fetched = (await textAt(join(git.gitDir, 'shallow'), disk)).split('\n').filter(isCommit).map(id => `^${id}`)
  const logged = new Set([...head, ...logs.flatMap(text => text.split('\n').flatMap(line => /^(\S+) (\S+) /.exec(line)?.slice(1) ?? [])).filter(isCommit)])
  return (await git.run(['rev-list', '--ignore-missing', 'HEAD', '--branches', '--not', '--remotes', '--not', '--stdin'], [...logged, ...fetched].map(id => `${id}\n`).join(''))).split('\n').filter(Boolean)
}

/**
 * The staged files whose content no commit has at their path: neither the one
 * the worktree is at, nor the one it was last seen at, for a branch that has
 * moved on since. Without an index nothing was ever staged.
 */
export const stagedOnly = async (git: CheckoutReader, disk: Disk): Promise<string[]> => {
  if (!await disk(() => lstat(join(git.gitDir, 'index'))).then(() => true, (error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return false; throw error })) return []
  const against = async (commit: string) => new Set((await git.run(['diff-index', '--cached', '--name-only', '--no-renames', '-z', commit, '--'])).split('\0').filter(Boolean))
  const last = (await textAt(join(git.gitDir, 'logs', 'HEAD'), disk)).trimEnd().split('\n').at(-1)?.split(' ')[1]
  const seen = last && isCommit(last) ? await against(last) : null
  if (seen && !seen.size) return []
  const now = await against('HEAD').catch((error: unknown) => { if (seen) return seen; throw error }) // Its branch may be gone.
  return [...now].filter(file => !seen || seen.has(file)).sort()
}

/** These as they are staged, each with its mode, object and stage: what a name alone does not say. */
export const stagedAs = async (git: CheckoutReader, files: readonly string[]): Promise<string[]> => {
  const wanted = new Set(files), found: string[] = []
  if (wanted.size) await git.fields(['ls-files', '--stage', '-z'], record => { if (wanted.has(record.slice(record.indexOf('\t') + 1))) found.push(record) })
  return found
}

/** Every commit a branch's own history names. `common` is the repository's own Git folder. */
export const branchHistory = (common: string, branch: string): Promise<ReadonlySet<string>> => loggedIn(join(common, 'logs', 'refs', 'heads', branch), 'the branch', read => read())

/** A full ref and what it pointed at when it was read. */
export interface RefAt { readonly ref: string; readonly at: string }
/** What a branch's own history names, those of it that nothing else has, and the refs that have the rest. */
export interface BranchHistory { readonly names: ReadonlySet<string>; readonly alone: readonly string[]; readonly on: readonly RefAt[] }

/**
 * The histories of branches that go together, none of which counts for another.
 * Null for one Git has no record of. `into` is where their work is, and nearly
 * always has all they name, so Git is asked once. Only what it lacks is looked
 * for on every other branch and tag; those that have it are answered as well,
 * since whoever deletes the branch then depends on them.
 */
export const branchHistories = async (git: CheckoutReader, common: string, branches: readonly string[], into: readonly RefAt[]): Promise<ReadonlyMap<string, BranchHistory | null>> => {
  const logs = await Promise.all(branches.map(async branch => [branch, await branchHistory(common, branch)
    .catch((error: unknown) => { if (error instanceof HistoryUnread) return null; throw error })] as const))
  const all = new Set(logs.flatMap(([, names]) => [...names ?? []]))
  const beyond = async (ids: readonly string[], refs: readonly RefAt[]): Promise<string[]> => ids.length
    ? (await git.run(['rev-list', '--ignore-missing', '--stdin'], [...ids, ...refs.map(({ at }) => `^${at}`)].map(id => `${id}\n`).join(''))).split('\n').filter(id => all.has(id)) : []
  const lacking = await beyond([...all], into)
  const not = new Set([...branches.map(branch => `refs/heads/${branch}`), ...into.map(({ ref }) => ref)])
  const others = lacking.length ? (await git.run(['for-each-ref', '--format=%(objectname) %(refname) %(symref)', ...lacking.map(id => `--contains=${id}`), 'refs/heads', 'refs/tags', 'refs/remotes']))
    .split('\n').flatMap(line => { const [at = '', ref = '', alias] = line.split(' '); return ref && !alias && !not.has(ref) ? [{ ref, at }] : [] }) : []
  const alone = others.length ? await beyond(lacking, others) : lacking
  return new Map(logs.map(([branch, names]) => [branch, names && { names, alone: alone.filter(id => names.has(id)), on: lacking.some(id => names.has(id)) ? [...into, ...others] : into }]))
}

export const shortCommit = (id: string): string => id.slice(0, 10)
/** The first of these commits, each with its first line. */
export const saidCommits = async (git: CheckoutReader, ids: readonly string[]): Promise<{ readonly id: string; readonly says: string }[]> => ids.length
  ? (await git.run(['log', '--no-walk=unsorted', '--format=%H %s', ...ids.slice(0, COMMITS_NAMED)])).split('\n').filter(Boolean).map(line => ({ id: shortCommit(line), says: line.slice(line.indexOf(' ') + 1).trim() })) : []

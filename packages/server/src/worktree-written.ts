import { randomBytes } from 'node:crypto'
import { utimes, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

import type { CheckoutReader } from './git-read.js'
import { lstat, readFile } from './plain-fs.js'
import { worktreeEntryOf } from './worktree-entry.js'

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
 * goes with the worktree.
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
  const plain = files.filter(file => file.mode.startsWith('100')), since: TrackedFile[] = []
  for (let at = 0; at < plain.length; at += AT_ONCE) {
    const found = await Promise.all(plain.slice(at, at + AT_ONCE).map(async file => {
      const info = await disk(() => lstat(join(git.root, file.path), { bigint: true })).catch(() => null) // Missing or unreadable is Git's to say.
      // Nobody can set this time back: a rename, a copy put over it or an edit with the old time all move it.
      return info?.isFile() && (until === null || info.ctimeNs > until)
    }))
    since.push(...plain.slice(at, at + AT_ONCE).filter((_, index) => found[index]))
  }
  const differ = await differing(git, since.length > FEW ? await converted(git, since) : since, disk)
  if (!differ.length) return { changed: [], untold: [] }
  const programs = await withPrograms(git, differ)
  return { changed: differ.filter(path => !programs.has(path)), untold: differ.filter(path => programs.has(path)) }
}

/** `cat-file` takes one question on a line, and drops blanks before a name and a line end after it. */
const asksAlone = (path: string): boolean => /\n|^[ \t]|\r$/.test(path)

const differing = async (git: CheckoutReader, files: readonly TrackedFile[], disk: Disk): Promise<string[]> => {
  const found: string[] = [], together = files.filter(file => !asksAlone(file.path))
  const compare = async (file: TrackedFile) => {
    const there = await disk(() => readFile(join(git.root, file.path)))
    let at = 0, same = true
    return {
      take: (part: Buffer): void => { same &&= at + part.length <= there.length && part.equals(there.subarray(at, at + part.length)); at += part.length },
      end: (): void => { if (!same || at !== there.length) found.push(file.path) },
    }
  }
  if (together.length) {
    // The sizes Git can print are those before the conversion, so a line nobody can guess stands between the files.
    const line = randomBytes(16).toString('hex'), between = Buffer.from(`\n${line}\n`)
    let rest: Buffer = Buffer.from('\n'), count = 0, now: Awaited<ReturnType<typeof compare>> | null = null
    await git.stream([...git.programsOff, 'cat-file', `--batch=${line}`, '--buffer', '--filters'], async chunk => {
      rest = Buffer.concat([rest, chunk])
      for (let end = rest.indexOf(between); end >= 0; end = rest.indexOf(between)) {
        now?.take(rest.subarray(0, end)); now?.end()
        now = await compare(together[count++]!)
        rest = rest.subarray(end + between.length)
      }
      const known = Math.max(0, rest.length - between.length)
      now?.take(rest.subarray(0, known))
      rest = rest.subarray(known)
    }, Buffer.from(together.map(({ oid, path }) => `${oid} ${path}\n`).join('')))
    if (!now || count !== together.length || rest.at(-1) !== 10) throw new Error('Git ended its files in the middle.')
    const last = now as Awaited<ReturnType<typeof compare>>
    last.take(rest.subarray(0, -1)); last.end()
  }
  for (const file of files) {
    if (!asksAlone(file.path)) continue
    const one = await compare(file)
    await git.stream([...git.programsOff, 'cat-file', '--filters', `--path=${file.path}`, file.oid], one.take)
    one.end()
  }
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

const COMMITS_NAMED = 20
/**
 * The commits the worktree's own history has and no branch, tag or remote
 * does, the newest first. The history of the branch it is on stays with the
 * branch, so what that names, such as a commit that was made again with better
 * words, does not go. Git is asked only when something is left after that.
 */
export const unnamedCommits = async (git: CheckoutReader, disk: Disk): Promise<string[]> => {
  const text = (path: string): Promise<string> => disk(() => readFile(path, 'utf8')).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return ''
    throw error
  })
  const named = (log: string): Set<string> => new Set(log.split('\n').flatMap(line => /^([0-9a-f]{40,64}) ([0-9a-f]{40,64}) /.exec(line)?.slice(1) ?? []).filter(id => !/^0+$/.test(id)))
  const own = named(await text(join(git.gitDir, 'logs', 'HEAD')))
  if (!own.size) return []
  const [common, head] = await Promise.all([text(join(git.gitDir, 'commondir')), text(join(git.gitDir, 'HEAD'))])
  const branch = /^ref: (refs\/heads\/.+)$/m.exec(head)?.[1]
  const kept = branch ? named(await text(join(resolve(git.gitDir, common.replace(/\r?\n$/, '')), 'logs', branch))) : new Set<string>()
  // Without a branch, whoever removes the worktree is asked about the commit it is at: another one may hold that too.
  if (!branch) kept.add(head.trim())
  const left = [...own].filter(id => !kept.has(id))
  if (!left.length) return []
  const found = await git.run(['rev-list', '--ignore-missing', `--max-count=${COMMITS_NAMED}`, '--not', '--branches', '--tags', '--remotes', '--not', '--stdin'],
    [...left, ...[...kept].map(id => `^${id}`)].map(id => `${id}\n`).join(''))
  return found.split('\n').filter(Boolean).map(id => `commit ${id.slice(0, 10)}`)
}
